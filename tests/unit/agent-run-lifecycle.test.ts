  const readiness = (continuity: ChapterReviewReadiness['continuity'], quality: ChapterReviewReadiness['quality'], revision = 3): ChapterReviewReadiness => ({
    ready: continuity === 'complete' && quality === 'complete', checksRequired: true,
    compilationId: 'comp', chapterId: 'c', revision, continuity, quality,
    continuityErrorCount: 0, qualityErrorCount: 0, qualityReportId: quality === 'complete' ? 'report' : null,
    requiredTools: [ ...(continuity === 'complete' ? [] : [{ name: 'continuity_validate' as const, args: { compilationId: 'comp' } }]),
      ...(quality === 'complete' ? [] : [{ name: 'quality_analyze' as const, args: { compilationId: 'comp' } }]) ],
  })

import { beginTextRequest, createTextRequestTrace, recordTextRequestFailure, withTextRequestTrace } from '../../api/lib/text-request-trace.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { AgentMessagePart, AgentStreamEvent, AgentStreamEventBody, AgentTodoItem, TaskSpec } from '../../shared/contracts/index.js'
import type { AgentTool, ToolContext, ToolResult } from '../../api/lib/agent/tools/types.js'
import type { chatWithTools as chatType } from '../../api/lib/ai-service.js'
import type { ChapterReviewReadiness } from '../../api/lib/agent/chapter-review-guard.js'
import type { WritingWorkflowMilestone } from '../../api/lib/agent/semantic-progress.js'
import { persistedContentHash } from '../../api/lib/agent/semantic-progress.js'
import { toolFailureInputHash } from '../../api/lib/agent/tool-local-failure.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { terminalCandidateSchema } from '../../api/lib/agent/terminal-state-review.js'
import { assembleContext } from '../../api/lib/agent/context.js'
import { AGENT_CONTENT_POLICY } from '../../api/lib/generative-content-policy.js'
import { BOOTSTRAP_NOVEL_SUMMARY } from '../../shared/contracts/novel-publish.js'
import { useAgentStore } from '../../src/features/studio/agent/agentStore'

const mocks = vi.hoisted(() => ({
  chat: vi.fn(), emit: vi.fn(), persist: vi.fn(async () => ({})), journal: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
  openAITools: vi.fn((): Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }> => []),
  update: vi.fn<(input: { data: Record<string, unknown> }) => Promise<{ taskSpec: TaskSpec | null; usage?: unknown; currentTurn?: number; startedAt?: Date; events?: Array<{ type: string; createdAt: Date }> }>>(async () => ({ taskSpec: null })), owner: vi.fn(async () => ({ userId: 'user' })), previous: vi.fn<(input?: { where?: Record<string, unknown> }) => Promise<unknown>>(async () => null),
  committedChapter: vi.fn(async () => false),
  realWritingCompletion: false,
  terminalCommitting: false,
  savedWorkflow: vi.fn(async (): Promise<WritingWorkflowMilestone[]> => []),
  todos: vi.fn(async (): Promise<AgentTodoItem[]> => []),
  priorRuns: vi.fn(),
  report: vi.fn(async (): Promise<{ chineseCharacters: number; content: string; evidence?: { targetAnalysisSupported?: boolean } }> => ({ chineseCharacters: 0, content: '' })),
  researchClaim: vi.fn(async (): Promise<{ sourceId: string; receiptId: string; purpose?: 'navigation' } | null> => null),
  researchTake: vi.fn(async (): Promise<{ sourceId: string; receiptId: string; purpose?: 'navigation' } | null> => null),
  researchDiscovery: vi.fn(async (): Promise<Awaited<ReturnType<typeof import('../../api/lib/agent/research-recovery.js').takeResearchDiscoveryHandoff>>> => null),
  researchPartial: vi.fn(async (): Promise<string | null> => '研究尚未完成：未完成有正文依据的写法分析。'),
  original: vi.fn<() => Promise<{ parts: Array<{ type: string; text: string }> } | null>>(async () => ({ parts: [{ type: 'text', text: '核对原任务的剩余工作。' }] })),
  tools: [] as AgentTool[],
  hiddenTools: [] as AgentTool[],
  skillReceipt: vi.fn(async () => ({})), skillLoads: vi.fn(async (...args: unknown[]) => { void args }),
  db: {} as Record<string, unknown>, runs: new Map<string, Record<string, unknown>>(),
  contextCompactionReceipts: [] as Array<Record<string, unknown>>,
  customModel: null as Record<string, unknown> | null,
  configurationChanges: [] as Array<{ response: Record<string, unknown> }>,
  buses: new Map<string, { close: () => Promise<void> }>(),
  runEvents: [] as Array<{ id?: string; runId: string; seq: number; type: string; payload: AgentStreamEvent; createdAt: Date }>,
  chapters: [] as Array<{ id: string; authorId: string; novelId: string; orderIndex: number; orderInVolume: number; volumeId: string; volume: { orderIndex: number; novelId: string; archivedAt: null }; title: string; content: string; revision: number; archivedAt: null }>,
  fixtureBudgetExhaustions: 0,
  admissionPrompt: '', sourcePrompt: null as string | null,
  currentOriginal: null as { prompt: string; taskSpec: TaskSpec } | null,
  reviewReadiness: vi.fn<() => Promise<ChapterReviewReadiness | null>>(async () => null),
  reviewWritePreflight: vi.fn(async (): Promise<{ kind: 'decision_required'; guidance: string } | null> => null),
  limitedDelivery: vi.fn(async () => null as import('../../api/lib/agent/writing-delivery-limitations.js').LimitedWritingDelivery | null),
  qualityRecovery: vi.fn(async () => null as import('../../api/lib/agent/quality-format-recovery.js').QualityFormatRecovery | null),
  completedRequests: vi.fn(async (): Promise<import('../../api/lib/agent/checkpoint.js').PendingReviewCall[]> => []),
  requestRecovery: vi.fn(async (): Promise<Awaited<ReturnType<typeof import('../../api/lib/agent/review-request-recovery.js').readReviewRequestRecovery>>> => []),
  cancelledReviews: vi.fn(async (): Promise<Awaited<ReturnType<typeof import('../../api/lib/agent/cancelled-review-recovery.js').readCancelledReviewRetirements>>> => []),
  settledQuality: vi.fn(async (): Promise<Awaited<ReturnType<typeof import('../../api/lib/agent/quality-review-admission.js').readSettledQualityReviews>>> => []),
  replacementReviews: vi.fn(async (): Promise<Awaited<ReturnType<typeof import('../../api/lib/agent/author-review-replacement.js').readAuthorReviewReplacements>>> => []),
  assertLimitedDelivery: vi.fn(async () => undefined),
  continuedContinuity: vi.fn(async (): Promise<Array<[string, string]>> => []),
  continuedReviews: vi.fn(async (): Promise<import('../../api/lib/agent/continued-review-recovery.js').ContinuedReviewRecovery[]> => []),
  continuedDispatch: vi.fn(async (_tx: unknown, _subject: unknown, _item: import('../../api/lib/agent/continued-review-recovery.js').ContinuedReviewRecovery, callId: string): Promise<import('../../api/lib/agent/continued-review-recovery.js').ContinuedReviewDispatchWitness | null> =>
    ({ callId, at: new Date(), compilationId: _item.compilationId, qualityContextHash: 'quality-context', repairInvariantHash: 'repair-context', specHash: 'spec' })),
  continuedRepair: vi.fn(async (): Promise<Awaited<ReturnType<typeof import('../../api/lib/agent/continued-review-recovery.js').readContinuedReviewRepairHandoff>>> => false),
  approval: vi.fn(async () => ({ approved: false, alwaysAllow: false, timedOut: false })),
  modelRuntime: vi.fn(async () => ({ tier: 'speed', contextWindowTokens: 128000, modelName: 'selected-current-model', provider: 'selected-provider', multiplierBps: 12000 })),
  offlineContinuity: vi.fn(async (): Promise<Awaited<ReturnType<typeof import('../../api/lib/agent/continuity-offline-recovery.js').readOfflineContinuityRecovery>>> => null),
  legacyAnchorRecovery: vi.fn(async (): Promise<import('../../api/lib/agent/legacy-input-recovery.js').LegacyAnchorInputRecovery | null> => null),
  continuityRecovery: vi.fn(async () => ({ removed: [] as import('../../api/lib/agent/tool-local-failure.js').ToolRestriction[],
    settled: [] as import('../../api/lib/agent/checkpoint.js').PendingReviewCall[], recovered: [] as string[], markers: [] as string[], chapterIds: [] as string[] })),
  reviewProbe: vi.fn(async () => ({ open: true } as { open: true } | { open: false; code: string; message: string })),
}))

// These cases exercise an ordinary (non-goal-owned) loop.  Keep the goal
// lookup explicit so the test fixture cannot accidentally hit the real
// AgentGoalExecution delegate when the loop checks its ownership boundary.
vi.mock('../../api/lib/agent/goal-fence.js', () => ({
  readGoalExecution: vi.fn(async () => undefined),
  assertGoalFence: vi.fn(async () => undefined),
  assertRunGoalFence: vi.fn(async () => undefined),
}))
vi.mock('../../api/lib/ai-service.js', () => ({ chatWithTools: mocks.chat }))
// The real guard has PostgreSQL/coverage regression cases. Here only its
// read-only observation is controlled to exercise real loop dispatch/order.
vi.mock('../../api/lib/agent/chapter-review-guard.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/chapter-review-guard.js')>(),
  readChapterReviewReadiness: mocks.reviewReadiness, readAdvisoryChapterReviewReadiness: mocks.reviewReadiness, probeChapterReviewRevision: mocks.reviewProbe,
}))
// Actual candidate construction and transactional admission have PostgreSQL
// coverage. These tests exercise how the real loop handles that decision.
vi.mock('../../api/lib/agent/tools/chapter-tools.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/tools/chapter-tools.js')>(),
  preflightChapterReviewWrite: mocks.reviewWritePreflight,
}))
// Database call/result authentication is covered by the PostgreSQL recovery suite.
// These loop-only fixtures contain no settled report witness.
vi.mock('../../api/lib/agent/review-request-recovery.js', () => ({ readReviewRequestRecovery: mocks.requestRecovery, readCompletedReviewRequestRecovery: mocks.completedRequests }))
vi.mock('../../api/lib/agent/cancelled-review-recovery.js', () => ({ readCancelledReviewRetirements: mocks.cancelledReviews }))
vi.mock('../../api/lib/agent/quality-review-admission.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/quality-review-admission.js')>(), readSettledQualityReviews: mocks.settledQuality,
}))
vi.mock('../../api/lib/agent/author-review-replacement.js', () => ({ readAuthorReviewReplacements: mocks.replacementReviews }))
vi.mock('../../api/lib/agent/continued-review-recovery.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/continued-review-recovery.js')>(),
  readContinuedReviewRecovery: mocks.continuedReviews,
  readContinuedReviewDispatchWitness: mocks.continuedDispatch, readContinuedReviewRepairHandoff: mocks.continuedRepair,
}))
vi.mock('../../api/lib/agent/quality-format-recovery.js', () => ({ readQualityFormatRecovery: mocks.qualityRecovery }))
vi.mock('../../api/lib/agent/writing-delivery-limitations.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../api/lib/agent/writing-delivery-limitations.js')>()),
  readLimitedWritingDelivery: mocks.limitedDelivery, assertLimitedWritingDelivery: mocks.assertLimitedDelivery,
  limitedReviewDependency: (content: string) => content === '连续性检查',
}))
vi.mock('../../api/lib/prisma.js', () => {
  type Query = { where?: Record<string, unknown>; data?: Record<string, unknown>; orderBy?: unknown }
  const matches = (row: Record<string, unknown>, where: Record<string, unknown> = {}) => Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true
    if (key === 'incomingChildGrant') return value === null
    if (key === 'taskSpec') {
      const clause = value as { equals: string }
      return (row.taskSpec as TaskSpec | null)?.id === clause.equals
    }
    if (key === 'volume') return matches(row.volume as Record<string, unknown>, value as Record<string, unknown>)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const clause = value as { in?: unknown[]; not?: unknown; path?: string[]; equals?: unknown }
      if (clause.path) return clause.path.reduce<unknown>((current, part) => (current as Record<string, unknown> | null)?.[part], row[key]) === clause.equals
      if (clause.in) return clause.in.includes(row[key])
      const numeric = clause as Record<string, unknown>
      const bounds = ['gt', 'gte', 'lt', 'lte'].filter(name => Object.hasOwn(numeric, name))
      if (bounds.length) return typeof row[key] === 'number' && bounds.every(name => {
        const actual = row[key] as number, bound = numeric[name]
        return typeof bound === 'number' && (name === 'gt' ? actual > bound : name === 'gte' ? actual >= bound : name === 'lt' ? actual < bound : actual <= bound)
      })
      if (Object.hasOwn(clause, 'not')) return row[key] !== clause.not
      throw new Error(`Unsupported fixture predicate: ${key}`)
    }
    return row[key] === value
  })
  const ownedRun = (input: Query) => [...mocks.runs.values()]
    .sort((a, b) => input.orderBy
      ? (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime() || String(a.id).localeCompare(String(b.id)) : 0)
    .find(row => matches(row, input.where)) ?? null
  const findRun = async (input: Query) => {
    if (input.where?.id && typeof input.where.id === 'object' && Object.hasOwn(input.where.id, 'not')) {
      const previous = await mocks.previous(input) as Record<string, unknown> | null
      if (previous) {
        const id = String(previous.id ?? 'original')
        const row = { ...mocks.runs.get('run'), ...previous, id, writingBindings: null,
          createdAt: previous.createdAt ?? new Date(0), startRequest: mocks.sourcePrompt ? { prompt: mocks.sourcePrompt } : null }
        mocks.runs.set(id, row)
        return row
      }
      return null
    }
    return ownedRun(input)
  }
  const db: Record<string, unknown> = {
  agentPersonalization: { findUnique: vi.fn(async () => null) },
  DataAccessError: class extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message) }
  },
  agentRun: {
    updateMany: async (input: Query & { data: Record<string, unknown> }) => {
      const row = ownedRun(input)
      if (!row) return { count: 0 }
      Object.assign(row, input.data)
      return { count: 1 }
    },
    update: async (input: Query & { data: Record<string, unknown> }) => {
      const result = await mocks.update(input)
      const id = String(input.where?.id ?? 'run')
      const row = { ...mocks.runs.get(id), ...result, ...input.data }
      mocks.runs.set(id, row)
      return row
    },
    findUniqueOrThrow: async (input: Query) => {
      const row = ownedRun(input)
      if (!row) throw new Error('Missing owned run')
      return { ...row, ...await mocks.owner() }
    },
    findFirst: findRun,
    findFirstOrThrow: async (input: Query) => {
      const row = await findRun(input)
      if (!row) throw new Error('Missing original owned task')
      return row
    },
    findMany: async (input: Query) => {
      if (input.where?.session) return [] // No spawned sessions in this ordinary-run fixture.
      if (input.where?.id && typeof input.where.id === 'object' && Object.hasOwn(input.where.id, 'not')) {
        const prior = await mocks.priorRuns(input) as Array<Record<string, unknown>>
        for (const [index, row] of prior.entries()) {
          const id = String(row.id)
          mocks.runs.set(id, { ...mocks.runs.get('run'), ...mocks.runs.get(id), ...row, id,
            createdAt: row.createdAt ?? new Date(index), startRequest: mocks.sourcePrompt ? { prompt: mocks.sourcePrompt } : null })
        }
        return prior
      }
      return [...mocks.runs.values()].filter(row => matches(row, input.where))
    }, count: vi.fn(async () => 0),
  },
  novel: { findFirst: vi.fn(async (input: Query) => matches({ id: 'novel', authorId: 'user', manuscriptRevision: 1 }, input.where) ? { id: 'novel', authorId: 'user', manuscriptRevision: 1 } : null),
    update: vi.fn() },
  coverAsset: { findFirst: vi.fn(async () => null) },
  chapter: {
    findMany: vi.fn(async (input: Query) => mocks.chapters.filter(row => matches(row, input.where))),
    findFirst: vi.fn(async (input: Query) => mocks.chapters.find(row => matches(row, input.where)) ?? null),
  },
  volume: { findFirst: vi.fn(async (input: Query) => matches({ id: 'volume', novelId: 'novel', archivedAt: null, orderIndex: 1 }, input.where) ? { id: 'volume' } : null) },
  agentChildExecutionGrant: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  storyCompilation: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
  chapterQualityReport: { findFirst: vi.fn(async () => null) },
  agentArtifact: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
  agentOperation: { count: vi.fn(async () => 0) },
  agentEffectReceipt: { findMany: vi.fn(async () => []) },
  agentSubtask: { findFirst: vi.fn(async () => ({ id: 'reader', name: '审阅', role: 'quality', enabled: true, triggerCondition: '本章', prompt: '核对两处' })) },
  agentSubtaskRun: { count: vi.fn(async () => 0), create: vi.fn(async () => ({ id: 'reader-run' })), update: vi.fn(async () => ({})) },
  agentSession: { update: vi.fn(async () => ({})), findUnique: vi.fn(async () => null),
    findFirst: vi.fn(async (input: Query) => matches({ id: 'session', userId: 'user', novelId: 'novel' }, input.where) ? { spawnedFromRunId: null, spawnedFromSessionId: null } : null) },
  agentMessage: { upsert: mocks.persist, create: mocks.persist, findUnique: vi.fn(async () => null), findFirst: mocks.original, findMany: vi.fn(async () => []) },
  agentQueuedRequest: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 1 })) },
  agentRunEvent: {
    findMany: vi.fn(async (input: Query) => {
      const order = input.orderBy as Record<string, 'asc' | 'desc'> | undefined
      return mocks.runEvents.filter(row => matches(row, input.where)).sort((a, b) => order?.seq === 'desc' ? b.seq - a.seq : a.seq - b.seq)
    }),
    count: vi.fn(async (input: Query) => mocks.runEvents.filter(row => matches(row, input.where)).length),
    findFirst: vi.fn(async (input: Query) => {
      const order = input.orderBy as Record<string, 'asc' | 'desc'> | undefined
      return mocks.runEvents.filter(row => matches(row, input.where)).sort((a, b) => {
        const difference = order?.seq ? a.seq - b.seq : a.createdAt.getTime() - b.createdAt.getTime()
        return Object.values(order ?? {})[0] === 'desc' ? -difference : difference
      })[0] ?? null
    }),
    create: vi.fn(async ({ data }: { data: Omit<typeof mocks.runEvents[number], 'createdAt'> }) => {
      if (mocks.runEvents.some(row => row.runId === data.runId && row.seq === data.seq)) throw new Error('Duplicate fixture run event')
      const row = { ...structuredClone(data), createdAt: new Date(data.payload.ts) }
      mocks.runEvents.push(row)
      return row
    }),
  },
  agentConfigurationChange: { findMany: vi.fn(async () => mocks.configurationChanges) },
  agentSkillRun: { upsert: mocks.skillReceipt },
  aiUsageLog: { findMany: vi.fn(async (input: Query) => mocks.contextCompactionReceipts.filter(row => matches(row, input.where))) },
  aiModelConfig: { findFirst: vi.fn(async (input: Query) => mocks.customModel && matches(mocks.customModel, input.where) ? mocks.customModel : null) },
  $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?').replace(/\s+/gu, ' ').trim()
    if (sql === 'SELECT id FROM agent_runs WHERE id = ? FOR UPDATE') return mocks.runs.has(String(values[0])) ? [{ id: values[0] }] : []
    if (sql === 'SELECT id FROM novels WHERE id = ? FOR UPDATE') return values[0] === 'novel' ? [{ id: 'novel' }] : []
    if (sql === 'SELECT id FROM agent_runs WHERE id = ? AND user_id = ? AND novel_id = ? FOR UPDATE') {
      const row = mocks.runs.get(String(values[0]))
      return row?.userId === values[1] && row.novelId === values[2] ? [{ id: row.id }] : []
    }
    if (sql === 'SELECT id FROM chapters WHERE id = ? FOR SHARE') return mocks.chapters.filter(row => row.id === values[0]).map(({ id }) => ({ id }))
    if (sql.startsWith('SELECT e.run_id AS "runId", e.type, jsonb_strip_nulls')) {
      const [runs, userId, novelId, sessionId, actions] = values as [
        { values: string[] }, string, string, string, { values: string[] },
      ]
      return mocks.runEvents.filter(({ runId, payload }) => {
        const run = mocks.runs.get(runId)
        return runs.values.includes(runId) && run?.userId === userId && run.novelId === novelId && run.sessionId === sessionId
          && run.engine === 'loop' && !run.runtimeProtocolVersion && !run.taskRootId
          && (payload.type === 'tool.call' && payload.toolName === 'chapter_create' && !payload.subagentCallId
            || payload.type === 'tool.result' && actions.values.includes(payload.toolName) && !payload.subagentCallId)
      }).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.seq - b.seq)
    }
    throw new Error(`Unsupported fixture lock: ${sql}`)
  }),
  $transaction: vi.fn(async (work: (tx: Record<string, unknown>) => Promise<unknown>) => {
    const runs = structuredClone(mocks.runs), events = structuredClone(mocks.runEvents)
    try { return await work(db) } catch (error) {
      mocks.runs = runs
      mocks.runEvents = events
      throw error
    }
  }),
  }
  mocks.db = db
  return {
  DataAccessError: db.DataAccessError,
  prisma: db,
  }
})
vi.mock('../../api/lib/credits.js', () => ({ getModelTierRuntime: mocks.modelRuntime }))
vi.mock('../../api/lib/agent/agents.js', () => ({
  getAgentDefinition: () => ({ type: 'test', model: 'test', title: '测试' }),
  getToolsForAgent: () => mocks.tools,
  applySessionToolPolicy: (tools: AgentTool[]) => tools,
}))
vi.mock('../../api/lib/agent/tools/registry.js', () => ({ allTools: [], getToolByName: (name: string) => [...mocks.tools, ...mocks.hiddenTools].find(tool => tool.name === name), toOpenAITools: mocks.openAITools }))
vi.mock('../../api/lib/agent/baseline.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/baseline.js')>(),
  getLastTouchedChapter: () => undefined,
}))
vi.mock('../../api/lib/agent/context.js', async importOriginal => ({ ...await importOriginal<typeof import('../../api/lib/agent/context.js')>(),
  assembleContext: vi.fn(async () => ({ messages: [] })), insertSubagentCatalog: vi.fn() }))
vi.mock('../../api/lib/agent/skills/receipts.js', () => ({ recordSkillLoads: mocks.skillLoads }))
vi.mock('../../api/lib/agent/skills/service.js', async () => {
  const { skillCatalog, SKILL_ROUTER_VERSION } = await import('../../api/lib/agent/skills/index.js')
  // Phase refresh consumes catalog and router identity together. Frozen-resource
  // persistence has real PostgreSQL coverage; these fixtures exercise the loop.
  return {
    resolveRuntimeSkillContext: vi.fn(async () => ({ catalog: skillCatalog, routerVersion: SKILL_ROUTER_VERSION })),
    resolveEnabledRuntimeSkills: vi.fn(async () => skillCatalog),
  }
})
vi.mock('../../api/lib/agent/context-engine.js', () => ({ captureUserDirectives: vi.fn(), compactSessionContext: vi.fn(async () => null) }))
vi.mock('../../api/lib/agent/story-memory.js', () => ({ syncNovelMemoryProjection: vi.fn(async () => null) }))
vi.mock('../../api/lib/agent/story-compiler.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api/lib/agent/story-compiler.js')>(),
  readPersistedWritingWorkflowMilestones: mocks.savedWorkflow,
}))
vi.mock('../../api/lib/agent/legacy-continuity-recovery.js', () => ({ readLegacyContinuityRecovery: mocks.continuityRecovery, readContinuedContinuityRecovery: mocks.continuedContinuity }))
vi.mock('../../api/lib/agent/legacy-input-recovery.js', () => ({ readLegacyAnchorInputRecovery: mocks.legacyAnchorRecovery }))
vi.mock('../../api/lib/agent/continuity-offline-recovery.js', () => ({ readOfflineContinuityRecovery: mocks.offlineContinuity }))
vi.mock('../../api/lib/agent/humanity-quality.js', () => ({ hasCommittedTaskChapter: mocks.committedChapter, qualityCompilationScope: vi.fn(async () => ({ runId: 'run' })) }))
vi.mock('../../api/lib/agent/saved-chapter-work.js', () => ({ readCurrentSavedTaskChapters: vi.fn(async () => []) }))
// Most cases isolate dispatch/recovery and already model a successful compiler
// commit with committedChapter. Give that explicit fixture its corresponding
// read-only delivery receipt. The presentation/CAS cases below use the actual
// writing-scope reader and assertion; PostgreSQL covers persisted rows too.
vi.mock('../../api/lib/agent/writing-scope.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../api/lib/agent/writing-scope.js')>()
  return { ...actual,
    readCompletedWritingPresentation: async (...args: Parameters<typeof actual.readCompletedWritingPresentation>) => {
      if (mocks.realWritingCompletion) return actual.readCompletedWritingPresentation(...args)
      if (!await mocks.committedChapter()) return null
      const chapter = mocks.chapters[0]
      return { chapters: [{ ...chapter, contentHash: 'a'.repeat(64), completion: { compilationId: 'loop-only-committed-fixture',
        qualityReportId: 'loop-only-report', commitHash: 'b'.repeat(64), reviewHash: 'c'.repeat(64), continuity: 'complete', quality: 'complete',
        continuityErrors: 0, qualityErrors: 0, openFindings: 0 } }], titleAndBodyOnly: false, presentation: null,
      presentationKind: 'completed_wrap_up', text: `已保存《${chapter.title}》。` }
    },
    assertCompletedWritingDelivery: async (...args: Parameters<typeof actual.assertCompletedWritingDelivery>) => {
      if (args[2].chapters[0].completion.compilationId === 'loop-only-committed-fixture') {
        if (!await mocks.committedChapter()) throw new Error('Synthetic committed receipt became stale')
        return
      }
      return actual.assertCompletedWritingDelivery(...args)
    },
  }
})
vi.mock('../../api/lib/agent/research-sources.js', async original => ({
  ...await original<typeof import('../../api/lib/agent/research-sources.js')>(),
  readResearchReportForDelivery: mocks.report,
}))
vi.mock('../../api/lib/agent/research-recovery.js', () => ({ claimResearchReadHandoff: mocks.researchClaim,
  takeResearchReadHandoff: mocks.researchTake, takeResearchDiscoveryHandoff: mocks.researchDiscovery, saveResearchLimitationDelivery: mocks.researchPartial }))
vi.mock('../../api/lib/agent2-feature-flags.js', () => ({ resolveAgent2FeatureFlags: () => ({}), isAgent2FeatureEnabled: (key: string) => key === 'memory2' }))
vi.mock('../../api/lib/agent/events.js', () => ({ createRunEventBus: (runId: string, initialSeq = 0) => {
  let seq = initialSeq
  const pending: AgentStreamEvent[] = []
  const emit = (body: AgentStreamEventBody, persist = true) => {
    const event = { ...body, runId, seq: ++seq, ts: new Date().toISOString() } as AgentStreamEvent
    if (persist) pending.push(event)
    mocks.emit(body)
    return event
  }
  const persist = async () => {
    await mocks.journal()
    for (const event of pending.splice(0)) {
      mocks.runEvents.push({ runId, seq: event.seq, type: event.type, payload: structuredClone(event), createdAt: new Date(event.ts) })
    }
  }
  const bus = {
    emit, emitTransient: (body: AgentStreamEventBody) => emit(body, false), persist,
    close: persist,
    get lastSeq() { return seq },
    publishPersistedStart: (event: Extract<AgentStreamEvent, { type: 'run.started' }>) => {
      if (event.runId !== runId || event.seq !== seq + 1 || !mocks.runEvents.some(row => row.runId === runId && row.seq === event.seq))
        throw new Error('Fixture start must already be committed in sequence')
      seq = event.seq
      mocks.emit(event)
    },
    commitTerminal: async (body: AgentStreamEventBody, work: (tx: Record<string, unknown>) => Promise<unknown>,
      preceding: Array<Extract<AgentStreamEventBody, { type: 'message.start' | 'text.final' }>> = []) => {
      await persist()
      mocks.terminalCommitting = true
      let result: unknown
      try { result = await work(mocks.db) } finally { mocks.terminalCommitting = false }
      return { result, publish: () => { for (const event of [...preceding, body]) emit(event) } }
    },
  }
  mocks.buses.set(runId, bus)
  return bus
}, getRunEventBus: (runId: string) => mocks.buses.get(runId),
  disposeRunEventBus: async (runId: string, expected?: unknown) => {
    const bus = mocks.buses.get(runId)
    if (expected && bus !== expected) return
    await mocks.dispose()
    await bus?.close()
    if (mocks.buses.get(runId) === bus) mocks.buses.delete(runId)
  },
}))
vi.mock('../../api/lib/agent/permissions.js', () => ({ cancelAllQuestions: vi.fn(), grantAlwaysAllow: vi.fn(), hasAlwaysAllow: () => false,
  rejectAllApprovals: vi.fn(), waitForApproval: mocks.approval, waitForQuestionAnswer: vi.fn() }))
vi.mock('../../api/lib/agent/tools/todo-tools.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/tools/todo-tools.js')>(),
  loadSessionTodoItems: mocks.todos, cancelTaskTodoItems: vi.fn(async () => []), renderTodoItems: (items: AgentTodoItem[]) => JSON.stringify(items),
}))
vi.mock('../../api/lib/agent/task-lineage.js', () => ({ getTaskRunIds: async () => ['run'] }))
vi.mock('../../api/lib/agent/tools/task-orchestration-tools.js', () => ({ ORCHESTRATION_TOOL_NAMES: new Set(), assertOrchestrationResumeGuard: vi.fn(), buildOrchestrationResumeNote: vi.fn() }))
vi.mock('../../api/lib/agent/session-title.js', () => ({ autoNameSession: vi.fn() }))

const { executeAgentRun: executeRealAgentRun, handleToolCall } = await import('../../api/lib/agent/loop.js')
const { runSubagentInline } = await import('../../api/lib/agent/subagent-runner.js')
const { env } = await import('../../api/config/env.js')
const { buildTaskSpec } = await import('../../api/lib/agent/task-spec.js')
const { DataAccessError } = await import('../../api/lib/prisma.js')
const { assembleContext } = await import('../../api/lib/agent/context.js')

function seedAdmission(prompt: string, chapterId: string | null = null) {
  mocks.admissionPrompt = prompt
  mocks.runs.set('run', { id: 'run', userId: 'user', novelId: 'novel', sessionId: 'session', chapterId,
    taskSpec: null, taskRootId: null, runtimeProtocolVersion: 0, engine: 'loop', status: 'queued', currentTurn: 0,
    usage: null, startedAt: null, createdAt: new Date(), writingBindings: null, manuscriptRevision: 1,
    startRequest: { prompt }, novel: { authorId: 'user', manuscriptRevision: 1 }, session: { sandboxMode: 'default', spawnedFromRunId: null } })
}
async function executeAgentRun(params: Parameters<typeof executeRealAgentRun>[0]) {
  // Seed the authenticated admission, rather than invent scope in a mocked guard.
  seedAdmission(params.prompt, params.chapterId)
  if (mocks.currentOriginal) {
    Object.assign(mocks.runs.get('run')!, { startRequest: { prompt: mocks.currentOriginal.prompt }, taskSpec: mocks.currentOriginal.taskSpec })
  }
  // Real admission resumes after the existing event journal, never from seq zero.
  const eventStartSeq = params.eventStartSeq ?? Math.max(0, ...mocks.runEvents.filter(event => event.runId === params.runId).map(event => event.seq))
  return executeRealAgentRun({ ...params, eventStartSeq })
}
function admitCurrentOriginal(prompt: string) {
  mocks.currentOriginal = { prompt, taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt }) }
}
type Response = Awaited<ReturnType<typeof chatType>>
const response = (content = '已完成。', toolCalls: Response['toolCalls'] = [], tokens = 10): Response => ({ content, toolCalls, reasoning: '', finishReason: toolCalls.length ? 'tool_calls' : 'stop', usage: { promptTokens: tokens, completionTokens: 0, totalTokens: tokens, promptCacheHitTokens: null, promptCacheMissTokens: null } })
const call = (id: string, name = 'chapter_read', args = '{}') => ({ id, name, arguments: args })
const withExplicitChecks = (commit: ReturnType<typeof call>, ...checks: string[]) => [
  ...checks.map((name, index) => call(`explicit_review_${commit.id}_${index}`, name,
    JSON.stringify({ compilationId: JSON.parse(commit.arguments).compilationId }))), commit,
]
const events = () => mocks.emit.mock.calls.map(([event]) => event as AgentStreamEventBody)
const commitEffects = new Map<AgentTool['execute'], ReturnType<typeof vi.fn>>()
const commitEffect = (item: AgentTool) => commitEffects.get(item.execute) ?? item.execute
function tool(name: string, execute: (ctx?: ToolContext, args?: unknown) => Promise<ToolResult>, readOnly = true): AgentTool {
  const effect = vi.fn(execute)
  let committed: { chapterId: string; revision: number; result: ToolResult } | undefined
  // A local commit records saved text; it does not automatically dispatch a
  // paid check or certify the separate report state.
  const handler: AgentTool['execute'] = name !== 'chapter_bridge_commit' ? effect : vi.fn(async (ctx, args) => {
    const state = await mocks.reviewReadiness()
    if (state && committed?.chapterId === state.chapterId && committed.revision === state.revision) return committed.result
    const result = await effect(ctx, args)
    const current = await mocks.reviewReadiness()
    if (result.outcome !== 'failed' && current) committed = { chapterId: current.chapterId, revision: current.revision, result }
    return result
  })
  commitEffects.set(handler, effect)
  return { name, title: name, description: '', readOnly, parameters: z.any(), permission: { plan: 'allow', build: 'allow', review: 'allow' }, execute: handler }
}

function fixtureBudgetExhausted(): never {
  mocks.fixtureBudgetExhaustions++
  throw new DataAccessError(402, 'CREDITS_EXHAUSTED', '合成fixture预算已耗尽；原请求结果与已计费用保留。')
}
function expectStatusNotices(allowInternalFailure = false) {
  const failures = events().filter(event => event.type === 'error')
  expect(failures.filter(event => !['run_paused', 'run_failed', 'credits_exhausted'].includes(event.code))).toEqual([])
  for (const failure of failures) {
    if (failure.code === 'credits_exhausted') {
      expect(mocks.fixtureBudgetExhaustions).toBeGreaterThan(0)
      expect(mocks.runs.get('run')?.status).toBe('failed')
      expect(failure.recoverable).toBe(false)
      expect(failure.message).toContain('额度')
      continue
    }
    if (!allowInternalFailure) expect(failure.message).not.toContain('任务执行遇到内部异常')
    expect(failure.message).toBe(mocks.runs.get('run')?.errorMessage ?? mocks.runs.get('run')?.outputSummary)
    expect(failure.recoverable).toBe(failure.code === 'run_paused')
  }
}
async function run(prompt = '检查当前章节', tokenBudget?: number, allowInternalFailure = false) {
  await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, tokenBudget })
  expectStatusNotices(allowInternalFailure)
}
function queue(...responses: Response[]) {
  // The finite synthetic provider budget ends only after the scenario's actual
  // queued observations. Production has no corresponding response-count cap.
  mocks.chat.mockImplementation(async () => fixtureBudgetExhausted())
  for (const item of responses) mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    for (const pending of item.toolCalls) input.onChunk?.({ type: 'tool-call-start', id: pending.id, name: pending.name })
    if (item.toolCalls.length === 0 || item.toolCalls.some(call => 'incomplete' in call && call.incomplete)) recordTextRequestFailure(item,
      { usageId: `settled-main-${mocks.chat.mock.calls.length}`, status: 'terminal', billingKnown: true },
      JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
    return item
  })
}

it('keeps progressing after repeated phrasing even when repetition reminders are enabled', async () => {
  const { env } = await import('../../api/config/env.js')
  const mode = env.agentRepeatGuardMode
  env.agentRepeatGuardMode = 'enforce'
  try {
    const read = tool('chapter_read', async () => ({ output: '已有新线索。' }))
    mocks.tools = [read]
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      for (const phrase of ['甲', '乙', '丙']) input.onChunk?.({ type: 'reasoning-delta', delta: phrase.repeat(250) })
      input.onChunk?.({ type: 'tool-call-start', id: 'read', name: read.name })
      return response('', [call('read', read.name)])
    })
    queue(response('本章已经交代了新线索。'))
    await run('核对本章的线索。')
    expect(read.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  } finally {
    env.agentRepeatGuardMode = mode
  }
})

it('publishes one activity title from an ordinary tool turn without streaming it as prose or dispatching a new call', async () => {
  const title = '核对老周的出场时间'
  const text = '第三章写的是老周先收到了电报。'
  const rawTitle = `<activity-title>${title}</activity-title>\n`
  const rawClosing = '<activity-title>交付核对结论</activity-title>\r\n'
  const read = call('read-chapter')
  const readTool = tool('chapter_read', async () => ({ output: '第三章的正文', summary: '已读取第三章' }))
  mocks.tools = [readTool]
  mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    input.onChunk?.({ type: 'text-delta', delta: rawTitle.slice(0, 5) })
    input.onChunk?.({ type: 'text-delta', delta: rawTitle.slice(5) })
    input.onChunk?.({ type: 'tool-call-start', id: read.id, name: read.name })
    return response(rawTitle, [read])
  }).mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    for (const delta of [rawClosing.slice(0, 8), rawClosing.slice(8, -1), '\n', text]) {
      input.onChunk?.({ type: 'text-delta', delta })
    }
    return { ...response(rawClosing + text), reasoning: '内部核对完成。' }
  })
  await run('核对老周的出场时间并给我结论。')
  const projected = events()
  expect(projected.filter(event => event.type === 'activity.title')).toEqual([
    { type: 'activity.title', messageId: expect.any(String), title },
  ])
  expect(projected.filter(event => event.type === 'tool.call')).toHaveLength(1)
  expect(projected.filter(event => event.type === 'tool.result')).toMatchObject([{ callId: read.id, ok: true, summary: '已读取第三章' }])
  expect(projected.filter(event => event.type === 'text.final' && event.text)).toEqual([
    expect.objectContaining({ type: 'text.final', text }),
  ])
  expect(projected.filter(event => event.type === 'text.delta' || event.type === 'text.final')).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'text.final', text }),
  ]))
  expect(JSON.stringify(projected.filter(event => event.type === 'text.delta' || event.type === 'text.final'))).not.toContain('activity-title')
  expect(projected.at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: text })
  const saved = (mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>)
    .map(([entry]) => entry.create?.parts)
  expect(saved).toContainEqual([{ type: 'reasoning', text: '内部核对完成。' }, { type: 'text', text }])
  expect(readTool.execute).toHaveBeenCalledTimes(1)
  expect(mocks.chat).toHaveBeenCalledTimes(2)
})

it('keeps a literal title-tag-only answer when the requested reply has no tool calls', async () => {
  const answer = '<activity-title>接下来我会检查正文</activity-title>'
  mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    input.onChunk?.({ type: 'text-delta', delta: answer.slice(0, 10) })
    input.onChunk?.({ type: 'text-delta', delta: answer.slice(10) })
    return response(answer)
  })
  await run(`请只逐字回复“${answer}”。`)
  expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: answer }))
  expect(events().map(event => event.type)).not.toContain('activity.title')
  expect(mocks.chat).toHaveBeenCalledTimes(1)
  expect(mocks.runs.get('run')?.status).toBe('completed')
})

it.each([
  { prompt: '写第十章细纲。', opening: '我先看《渡口》的章末，核对细纲从哪里接上。', closing: '第十章细纲已保存到原大纲下。这章接在渡口的夜班之后。守夜人捡到的信落到迟归的船夫手里，把两人的选择连了起来。' },
  { prompt: '写第十章细纲并保存，也把完整细纲给我。', opening: '', closing: '## 第十章细纲\n\n第一场，渡口的守夜人捡到一封信。\n\n第二场，守夜人将信交给迟归的船夫。' },
])('shows only model prose around tool execution and preserves the requested closing: $prompt', async ({ prompt, opening, closing }) => {
  const { enableAgentWritingScope } = await import('../../api/lib/agent/agent-writing-scope.js')
  const taskSpec = enableAgentWritingScope(buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt, authorWritingProtocol: 2 }))
  mocks.currentOriginal = { prompt, taskSpec }
  const read = call('read', 'chapter_read')
  const plan = call('save', 'plan_save')
  const planBody = '第一场，渡口的守夜人捡到一封信。\n\n第二场，守夜人将信交给迟归的船夫。'
  mocks.tools = [
    tool('chapter_read', async () => ({ output: '前章停在渡口。' })),
    tool('plan_save', async () => ({ output: '已保存',
      display: { kind: 'planFile', artifactId: 'plan-10', title: '第十章细纲', content: planBody } }), false),
  ]
  mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    const content = opening ? `<activity-title>核对前章的结尾</activity-title>\n${opening}` : '<activity-title>总结这一步的结果</activity-title>'
    if (content) input.onChunk?.({ type: 'text-delta', delta: content })
    input.onChunk?.({ type: 'tool-call-start', id: read.id, name: read.name })
    return response(content, [read])
  }).mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    input.onChunk?.({ type: 'tool-call-start', id: plan.id, name: plan.name })
    return response('', [plan])
  }).mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    const instructions = input.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n')
    expect(instructions).toContain('说明作品树「计划」中的名称和本次最有用的安排')
    expect(instructions).toContain('作者同时要求在聊天中交付完整计划或解释时，按原请求提供')
    return response(closing)
  })
  await run(prompt)
  expect(events().filter(event => event.type === 'error' || event.type === 'run.paused' || event.type === 'run.finished'))
    .toEqual([expect.objectContaining({ type: 'run.finished', status: 'succeeded', outputSummary: closing })])
  const ordered = events().flatMap(event => event.type === 'text.final' && event.text ? [event.text]
    : event.type === 'tool.call' || event.type === 'tool.result' ? [`${event.type}:${event.callId}`] : [])
  expect(ordered).toEqual([
    ...(opening ? [opening] : []), 'tool.call:read', 'tool.result:read',
    'tool.call:save', 'tool.result:save', closing,
  ])
  expect(events().filter(event => event.type === 'activity.title')).toHaveLength(opening ? 1 : 0)
  expect(mocks.chat).toHaveBeenCalledTimes(3)
  expect(mocks.tools[1].execute).toHaveBeenCalledOnce()
  const persisted = (mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>)
    .flatMap(([entry]) => entry.create?.parts ?? [])
  expect(persisted).toContainEqual(expect.objectContaining({ type: 'tool-call', callId: plan.id, display: expect.objectContaining({ content: planBody }) }))
  expect(persisted).toContainEqual({ type: 'text', text: closing })
})

it.each(['run', 'other-run'])('keeps a resumed read silent regardless of prior tool history: %s', async priorRun => {
  const prompt = '核对前文的人物出场时间。'
  admitCurrentOriginal(prompt)
  const payload: AgentStreamEvent = { type: 'tool.call', runId: priorRun, seq: 1, ts: 1, messageId: 'old-message',
    callId: 'old-read', toolName: 'chapter_read', title: '读取章节', args: {} }
  mocks.runEvents.push({ runId: priorRun, seq: 1, type: payload.type, payload, createdAt: new Date(1) })
  const read = tool('chapter_read', async () => ({ output: '前章的人物在黄昏抵达。' }))
  mocks.tools = [read]
  queue(response('', [call('new-read', read.name)]), response('人物在黄昏抵达。'))
  await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c',
    mode: 'build', prompt, resume: true })
  expect(events().filter(event => event.type === 'text.final' && event.text)).toEqual([
    expect.objectContaining({ text: '人物在黄昏抵达。' }),
  ])
  expect(read.execute).toHaveBeenCalledOnce()
  expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
})

it.each(['during-tool', 'during-closing'])('answers an intervening author question in the original run and continues the saved task: %s', async timing => {
  const { prisma } = await import('../../api/lib/prisma.js')
  const { LIVE_INPUT_REPLY_GUIDANCE, LIVE_INPUT_RESUME_GUIDANCE } = await import('../../api/lib/agent/goal-steering-message.js')
  const queue = vi.mocked(prisma.agentQueuedRequest)
  const question = '主角在哪里？'
  const input = { id: 'queued', payload: { sessionId: 'session', novelId: 'novel', mode: 'build', prompt: question } }
  const announceInput = () => { queue.findMany.mockResolvedValueOnce([input] as never) }
  const read = tool('chapter_read', async () => {
    if (timing === 'during-tool') announceInput()
    return { output: '主角在渡口。' }
  })
  const save = tool('plan_save', async () => ({ output: '计划已保存', display: { kind: 'planFile', artifactId: 'one', title: '大纲', content: '下一场过河。' } }), false)
  mocks.tools = [read, save]
  const sequence: string[] = []
  mocks.chat.mockImplementation(async (request: Parameters<typeof chatType>[0]) => {
    if (sequence.length > 5) return fixtureBudgetExhausted()
    if (request.messages.some(message => message.content === LIVE_INPUT_REPLY_GUIDANCE)) {
      expect(JSON.stringify(request.messages)).toContain(question)
      expect(request.tools).toEqual([])
      sequence.push('answer')
      return response('主角在渡口。')
    }
    if (request.messages.some(message => message.content === LIVE_INPUT_RESUME_GUIDANCE) && !sequence.includes('save')) {
      sequence.push('save')
      return response('', [call('save', save.name, '{}')])
    }
    if (!sequence.length) {
      sequence.push('read')
      return response('', [call('read', read.name, '{}')])
    }
    if (timing === 'during-closing' && !sequence.includes('closing')) {
      sequence.push('closing')
      announceInput()
      queue.findFirst.mockResolvedValueOnce({ id: 'queued' } as never)
    }
    return response('下一场安排在河对岸。')
  })
  await run('读取这一章，然后整理情节。')
  expect(sequence).toEqual(timing === 'during-tool' ? ['read', 'answer', 'save'] : ['read', 'closing', 'answer', 'save'])
  expect(save.execute).toHaveBeenCalledOnce()
  expect(read.execute).toHaveBeenCalledOnce()
  expect(events().filter(event => event.type === 'run.started')).toHaveLength(1)
  expect(events().filter(event => event.type === 'run.finished' || event.type === 'run.paused' || event.type === 'error'))
    .toEqual([expect.objectContaining({ type: 'run.finished', status: 'succeeded' })])
  expect(queue.updateMany).toHaveBeenCalledOnce()
})

it('handles consecutive live questions and ignores an unoffered edit proposed during a reply', async () => {
  vi.mocked(assembleContext).mockImplementationOnce(async input => ({ messages: [{ role: 'user', content: input.prompt }] }) as Awaited<ReturnType<typeof assembleContext>>)
  const { prisma } = await import('../../api/lib/prisma.js')
  const { LIVE_INPUT_REPLY_GUIDANCE } = await import('../../api/lib/agent/goal-steering-message.js')
  const queue = vi.mocked(prisma.agentQueuedRequest)
  const inject = (id: string, prompt: string) => queue.findMany.mockResolvedValueOnce([{ id, payload: {
    sessionId: 'session', novelId: 'novel', mode: 'build', prompt,
  } }] as never)
  const read = tool('chapter_read', async () => { inject('one', '角色叫什么？'); return { output: '主角叫小叶。' } })
  const edit = tool('chapter_edit', async () => ({ output: '不应执行这次修改' }), false)
  mocks.tools = [read, edit]
  mocks.chat.mockImplementationOnce(async () => response('', [call('read', read.name, '{}')]))
    .mockImplementationOnce(async request => {
      expect(request.tools).toEqual([])
      inject('two', '她在哪里？')
      return response('', [call('unoffered-edit', edit.name, '{}')])
    })
    .mockImplementationOnce(async request => {
      expect(request.messages.some((item: { content: unknown }) => item.content === LIVE_INPUT_REPLY_GUIDANCE)).toBe(true)
      expect(JSON.stringify(request.messages)).toContain('她在哪里？')
      return response('小叶在码头。')
    })
    .mockImplementationOnce(async request => {
      expect(JSON.stringify(request.messages)).toContain('核对开场')
      expect(JSON.stringify(request.messages)).toContain('角色叫什么')
      return response('已核对开场，主角小叶在码头等船。')
    })
  await run('核对开场。')
  expect(read.execute).toHaveBeenCalledOnce()
  expect(edit.execute).not.toHaveBeenCalled()
  expect(events().filter(event => event.type === 'run.started')).toHaveLength(1)
  expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  expect(queue.updateMany).toHaveBeenCalledTimes(2)
})

it('retains real prose received after a preview when the provider stream is cancelled', async () => {
  const text = '前一章的最后一场停在渡口。'
  mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
    input.onChunk?.({ type: 'tool-call-start', id: 'preview', name: 'chapter_read' })
    input.onChunk?.({ type: 'text-delta', delta: text })
    throw new DOMException('cancelled by author', 'AbortError')
  })
  await run('核对前章并写细纲。')
  expect(events().filter(event => event.type === 'text.final')).toEqual([
    expect.objectContaining({ text }),
  ])
  expect(events().findIndex(event => event.type === 'text.delta' && event.delta.includes('前一章')))
    .toBeGreaterThan(events().findIndex(event => event.type === 'tool.delta'))
  expect(events().filter(event => event.type === 'tool.call')).toEqual([])
  expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
  expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({
    create: expect.objectContaining({ parts: [{ type: 'text', text }] }),
  }))
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.fixtureBudgetExhaustions = 0
  mocks.chat.mockReset().mockImplementation(async () => fixtureBudgetExhausted())
  mocks.journal.mockReset().mockResolvedValue(undefined)
  mocks.report.mockReset()
  mocks.report.mockResolvedValue({ chineseCharacters: 0, content: '' })
  mocks.researchClaim.mockReset().mockResolvedValue(null)
  mocks.researchTake.mockReset().mockResolvedValue(null)
  mocks.researchDiscovery.mockReset().mockResolvedValue(null)
  mocks.researchPartial.mockReset().mockResolvedValue('研究尚未完成：未完成有正文依据的写法分析。')
  mocks.original.mockReset()
  mocks.original.mockImplementation(async () => ({ parts: [{ type: 'text', text: mocks.sourcePrompt ?? mocks.admissionPrompt }] }))
  mocks.update.mockReset()
  mocks.update.mockImplementation(async () => ({} as { taskSpec: TaskSpec | null }))
  mocks.owner.mockReset()
  mocks.owner.mockResolvedValue({ userId: 'user' })
  mocks.sourcePrompt = null
  mocks.currentOriginal = null
  mocks.reviewReadiness.mockReset().mockResolvedValue(null)
  mocks.reviewWritePreflight.mockReset().mockResolvedValue(null)
  mocks.limitedDelivery.mockReset().mockResolvedValue(null)
  mocks.qualityRecovery.mockReset().mockResolvedValue(null)
  mocks.settledQuality.mockReset().mockResolvedValue([])
  mocks.replacementReviews.mockReset().mockResolvedValue([])
  mocks.requestRecovery.mockReset().mockResolvedValue([])
  mocks.completedRequests.mockReset().mockResolvedValue([])
  mocks.cancelledReviews.mockReset().mockResolvedValue([])
  mocks.continuedContinuity.mockReset().mockResolvedValue([])
  mocks.continuedReviews.mockReset().mockResolvedValue([])
  mocks.continuedDispatch.mockReset().mockImplementation(async (_tx, _subject, _item, callId) =>
    ({ callId, at: new Date(), compilationId: _item.compilationId, qualityContextHash: 'quality-context', repairInvariantHash: 'repair-context', specHash: 'spec' }))
  mocks.continuedRepair.mockReset().mockResolvedValue(false)
  mocks.approval.mockReset().mockResolvedValue({ approved: false, alwaysAllow: false, timedOut: false })
  mocks.modelRuntime.mockReset().mockResolvedValue({ tier: 'speed', contextWindowTokens: 128000, modelName: 'selected-current-model', provider: 'selected-provider', multiplierBps: 12000 })
  mocks.offlineContinuity.mockReset().mockResolvedValue(null)
  mocks.legacyAnchorRecovery.mockReset().mockResolvedValue(null)
  mocks.continuityRecovery.mockReset().mockResolvedValue({ removed: [], settled: [], recovered: [], markers: [], chapterIds: [] })
  mocks.assertLimitedDelivery.mockReset().mockResolvedValue(undefined)
  mocks.reviewProbe.mockReset().mockResolvedValue({ open: true })
  mocks.runs.clear()
  mocks.contextCompactionReceipts = []
  mocks.customModel = null
  mocks.configurationChanges = []
  mocks.runEvents = []
  mocks.buses.clear()
  mocks.chapters = Array.from({ length: 19 }, (_, index) => ({ id: index === 0 ? 'c' : `chapter-${index + 1}`,
    authorId: 'user', novelId: 'novel', orderIndex: index + 1, orderInVolume: index + 1, volumeId: 'volume', volume: { orderIndex: 1, novelId: 'novel', archivedAt: null },
    title: `第${index + 1}章`, content: '当前章节正文', revision: 1, archivedAt: null }))
  seedAdmission('检查当前章节', 'c')
  mocks.todos.mockResolvedValue([])
  mocks.committedChapter.mockResolvedValue(false)
  mocks.realWritingCompletion = false
  mocks.terminalCommitting = false
  mocks.savedWorkflow.mockReset().mockResolvedValue([])
  mocks.previous.mockResolvedValue(null)
  mocks.priorRuns.mockReset()
  mocks.priorRuns.mockResolvedValue([])
  mocks.tools = [tool('chapter_read', async () => ({ output: '当前章节正文' }))]
  mocks.hiddenTools = []
})

function context(): ToolContext {
  return {
    userId: 'user', novelId: 'novel', chapterId: null, sessionId: 'session', runId: 'run',
    callId: 'call', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium',
    signal: new AbortController().signal, emit: mocks.emit,
  }
}

describe('legacy startup and owner event fencing in the real execution loop', () => {
  it.each(['replaced', 'tampered'] as const)('stops an executor after its startup owner is %s without overwriting terminal state', async change => {
    const read = tool('chapter_read', async () => {
      const owner = mocks.runEvents.find(event => event.type === 'run.started')!
      const payload = { ...owner.payload, title: '另一个执行实例' } as AgentStreamEvent
      if (change === 'replaced') mocks.runEvents.push({ ...owner, seq: 100, payload: { ...payload, seq: 100 } })
      else owner.payload = payload
      return { output: '当前章节正文' }
    })
    mocks.tools = [read]
    queue(response('', [call('owner-fenced-read')]), response('不能由旧 owner 提交的终态'))
    await run()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'running' })
    expect(events().filter(event => event.type === 'run.finished' || event.type === 'run.paused')).toEqual([])
    expect(mocks.update.mock.calls.flatMap(([input]) => input.data.status ? [input.data.status] : [])).toEqual(['running'])
    expect(mocks.dispose).toHaveBeenCalledOnce()
  })

  it('rolls back startup status when the proposed event sequence is already committed', async () => {
    const payload = { type: 'run.started', runId: 'run', seq: 1, ts: new Date(0).toISOString(),
      agent: { type: 'test', title: '旧执行', model: 'speed' }, mode: 'build', title: '旧启动' } as const
    mocks.runEvents.push({ runId: 'run', seq: 1, type: payload.type, payload, createdAt: new Date(0) })
    await executeRealAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c',
      mode: 'build', prompt: '检查当前章节', eventStartSeq: 0 })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'queued', startedAt: null })
    expect(mocks.runEvents).toEqual([{ runId: 'run', seq: 1, type: payload.type, payload, createdAt: new Date(0) }])
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.persist).not.toHaveBeenCalled()
    expect(events().filter(event => event.type === 'run.started' || event.type === 'run.finished' || event.type === 'run.paused')).toEqual([])
  })
})

describe('server assessment fallback in the real execution loop', () => {
  it('refreshes the same bridge after a failed assessment saves a new candidate', async () => {
    let candidate = 'old candidate hash'
    const read = tool('chapter_bridge_get', async () => ({ output: candidate }))
    const check = tool('continuity_validate', async () => {
      candidate = 'new candidate hash'
      return { outcome: 'failed', failureCode: 'CONTINUITY_REPORT_INCOMPLETE', output: 'Report incomplete; candidate saved.' }
    })
    mocks.tools = [read, check]
    queue(response('', [call('bridge-before', read.name, '{"compilationId":"comp"}'),
      call('failed-check', check.name, '{"compilationId":"comp"}'),
      call('bridge-after', read.name, '{"compilationId":"comp"}')]), response('检查未完成，正文保留。'))
    await run()
    expect(check.execute).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledTimes(2)
    expect(events()).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool.result', callId: 'failed-check', ok: false }),
      expect.objectContaining({ type: 'tool.result', callId: 'bridge-after', ok: true }),
    ]))
    const observations = mocks.chat.mock.calls.flatMap(([input]) => input.messages ?? [])
    expect(observations).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'tool', toolCallId: 'bridge-after', content: expect.stringContaining('new candidate hash') })]))
  })
  it('defers an early conditional edit without dispatch and then runs the original missing check once', async () => {
    let state = readiness('complete', 'missing')
    const guidance = '条件局部修订尚缺 quality_analyze；提议未执行，不重发未知请求。'
    mocks.reviewReadiness.mockImplementation(async () => state)
    mocks.reviewWritePreflight.mockResolvedValue({ kind: 'decision_required', guidance })
    const edit = tool('chapter_edit_range', async () => { throw Error('Conditional writer must not execute before its check') }, false)
    const check = tool('quality_analyze', async () => { state = readiness('complete', 'complete'); return { output: '当前版本质量检查已完成，无需改文' } })
    mocks.tools = [edit, check]
    queue(response('', [call('early-conditional', edit.name, '{"chapterId":"c","oldText":"当前章节正文","newText":"另一种表达"}'),
      call('required-quality', check.name, '{"compilationId":"comp"}')]), response('保留正文与真实检查结果。'))
    await run('检查当前章节，如有确证问题只作局部修订。')
    expect(edit.execute).not.toHaveBeenCalled()
    expect(check.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.deferred', callId: 'early-conditional', execution: 'not_dispatched', reason: guidance }))
    expect(events().filter(event => (event.type === 'tool.call' || event.type === 'tool.result') && event.callId === 'early-conditional')).toEqual([])
  })
  it('keeps a scope refusal failed with the original visible summary and no new display', async () => {
    const reason = '第 2 项补丁超出当前完整检查逐字证实的问题范围，本批补丁均未写入。'
    const edit = tool('chapter_edit_range', async () => { throw new DataAccessError(409, 'AUTHOR_LOCAL_SCOPE', reason) }, false)
    mocks.tools = [edit]
    queue(response('', [call('scope-refusal', edit.name, '{"chapterId":"c"}')]), response('该提议未执行，原文保留。'))
    await run('局部修订当前章节')
    expect(edit.execute).toHaveBeenCalledOnce()
    const result = events().find(event => event.type === 'tool.result' && event.callId === 'scope-refusal')
    expect(result).toMatchObject({ ok: false, failureCode: 'AUTHOR_LOCAL_SCOPE', summary: '执行失败' })
    expect(result).not.toHaveProperty('display')
  })
  it('defers repeated advisory-driven writes and accepts current reasoned retention in the same batch', async () => {
    let state = { ...readiness('complete', 'complete'), decisionPending: true }
    mocks.reviewReadiness.mockImplementation(async () => state)
    const guidance = '当前正文已进入核验；新增文风建议保留具体理由，提交当前报告，不再改稿重新检查。'
    mocks.reviewWritePreflight.mockResolvedValue({ kind: 'decision_required', guidance })
    const writers = ['chapter_edit_range', 'chapter_write', 'chapter_append'].map(name => tool(name, async () => {
      throw new Error('A deferred advisory proposal must not reach its writer')
    }, false))
    const check = tool('continuity_validate', async () => { throw new Error('Current assessment must not be repurchased') })
    const retainedFindings = [{ source: 'quality', reportId: 'current-report', findingId: 'current-advice', reason: '当前动作承接完整，保留简洁叙述而不新增解释。' }]
    const commit = tool('chapter_bridge_commit', async () => {
      state = { ...state, decisionPending: false }
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '已提交当前检查与具体保留决定' }
    }, false)
    mocks.tools = [...writers, check, commit]
    const before = structuredClone(mocks.chapters)
    queue(response('', [
      ...Array.from({ length: 6 }, (_, index) => call(`advisory-${index}`, writers[index % 3].name,
        JSON.stringify({ chapterId: 'c', content: `另一种措辞${index}`, oldText: '当前章节正文', newText: `另一种措辞${index}` }))),
      call('retain-and-commit', commit.name, JSON.stringify({ compilationId: 'comp', retainedFindings })),
    ]), response('已保存正文和检查结果。'))
    await run('写下一章')
    expect(mocks.reviewWritePreflight).toHaveBeenCalledTimes(6)
    writers.forEach(writer => expect(writer.execute).not.toHaveBeenCalled())
    expect(check.execute).not.toHaveBeenCalled()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledWith(expect.anything(), { compilationId: 'comp', retainedFindings })
    expect(mocks.chapters).toEqual(before)
    const deferred = events().filter(event => event.type === 'tool.deferred' && event.callId.startsWith('advisory-'))
    expect(deferred).toHaveLength(6)
    expect(deferred.every(event => event.type === 'tool.deferred' && event.execution === 'not_dispatched' && event.reason === guidance)).toBe(true)
    expect(events().filter(event => (event.type === 'tool.call' || event.type === 'tool.result') && event.callId.startsWith('advisory-'))).toEqual([])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['canonical', 'encoded-restricted'] as const)('resumes the old schema-blocked next49 checkpoint through actual prerequisites and body without a budget or grace reset: %s', async encoding => {
    const { storyCompilerPrepareTool } = await import('../../api/lib/agent/tools/story-compiler-tools.js')
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 49, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false,
      tailVolume: { version: 1, previousChapterId: 'previous48', previousRevision: 6, targetOrderIndex: 49 } }
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const canonicalPrepare = { targetOrderIndex: 49, intentSummary: '承接前章推进本章目标', volumeDecision: { kind: 'continue', reason: '当前卷真实目标尚未收束' } }
    const wirePrepare = { ...canonicalPrepare, volumeDecision: JSON.stringify(canonicalPrepare.volumeDecision) }
    const restriction = { action: encoding === 'canonical' ? 'chapter_create' : 'story_compiler_prepare', target: 'c', code: 'TOOL_SCHEMA_INVALID',
      reason: '连续三次参数无效，该工具未完成；继续其他可执行工作。',
      ...(encoding === 'encoded-restricted' ? { inputHash: toolFailureInputHash('story_compiler_prepare', wirePrepare) } : {}) }
    const stagnantBatches = encoding === 'canonical' ? 4 : 5
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 30529, stagnantBatches, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 2, readBaseline: 0, progressSignatures: [], toolRestrictions: [restriction] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 5, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 324803, completionTokens: 4959, totalTokens: 329762, checkpoint } })
    const milestone = (phase: 'prepare' | 'scenes'): WritingWorkflowMilestone => ({ version: 1, userId: 'user', novelId: 'novel', runId: 'run', targetOrderIndex: 49, phase })
    const prepare = { ...tool('story_compiler_prepare', async () => ({ output: '第49章实际准备已保存', workflowMilestone: milestone('prepare') }), false),
      parameters: storyCompilerPrepareTool.parameters }
    const scene = tool('scene_task_build', async () => ({ output: '第49章实际场景已保存', workflowMilestone: milestone('scenes') }), false)
    const create = { ...tool('chapter_create', async () => ({ output: '新49已创建，复用现有卷' }), false), parameters: z.object({ title: z.string() }).strict() }
    const write = tool('chapter_write', async () => ({ output: '第49章真实正文已保存', display: { kind: 'chapterDiff', chapterId: 'new49', chapterTitle: '风眼',
      before: '', after: '第49章真实新正文', appliedDirectly: true } }), false)
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '已完成实际终态', requiredResult: { targetId: 'new49', contentHash: 'a'.repeat(64) } } }, false)
    mocks.tools = [prepare, scene, create, write, commit]
    mocks.chat.mockImplementationOnce(async input => {
      expect(input.messages.map((message: { content?: unknown }) => message.content).join('\n')).toContain('已授权新建全书第49章')
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 329762, checkpoint: { stagnantBatches, tokenBudget: 500,
        toolRestrictions: [{ ...restriction, inputHash: expect.any(String) }] } })
      return response('', [call('correct-prepare', prepare.name, JSON.stringify(encoding === 'canonical' ? canonicalPrepare : wirePrepare))])
    })
    queue(response('', [call('scene', scene.name)]), response('', [call('create', create.name, '{"title":"风眼"}')]),
      response('', [call('write49', write.name, '{"chapterId":"new49"}')]), response('', [call('commit49', commit.name)]), response('已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(prepare.execute).toHaveBeenCalledOnce()
    expect(prepare.execute).toHaveBeenCalledWith(expect.anything(), canonicalPrepare)
    expect(create.execute).toHaveBeenCalledOnce()
    expect(create.execute).toHaveBeenCalledWith(expect.anything(), { title: '风眼' })
    expect(write.execute).toHaveBeenCalledWith(expect.anything(), { chapterId: 'new49' })
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 329822, checkpoint: { maxTurns: 1, tokenBudget: 500, readProgress: 2,
      writeProgress: 2, stagnantBatches: 0, toolRestrictions: [{ ...restriction, inputHash: expect.any(String) }] } })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('does not dispatch if the custom model changed after Continue admission', async () => {
    mocks.modelRuntime.mockResolvedValue({ tier: 'custom', provider: 'fixture', modelName: 'other', multiplierBps: 0,
      customModelRevision: 6, contextWindowTokens: 128000 })
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c',
      mode: 'build', modelTier: 'custom', customModelId: 'mine', continueCustomRevision: 5, prompt: '继续' })
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'model_configuration_changed' })
  })
  it('does not grant a schema-blocked resume a reading grace or bypass unknown review outcomes', async () => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 49, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 2, readBaseline: 0, progressSignatures: [],
      toolRestrictions: [{ action: 'chapter_create', target: 'c', code: 'TOOL_SCHEMA_INVALID', reason: '原参数失败' }],
      pendingReviews: [{ compilationId: 'unknown', chapterId: 'c', revision: 6, toolName: 'continuity_validate', callId: 'paid-unknown' }] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 5, startedAt: new Date(checkpoint.runStartedAt), usage: { promptTokens: 329762, completionTokens: 0, totalTokens: 329762, checkpoint } })
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 329762, checkpoint: { stagnantBatches: 4, tokenBudget: 500, pendingReviews: checkpoint.pendingReviews } })
  })
  it.each(['old-compilation', 'standalone'] as const)('does not replay a %s unknown review by changing compilation aliases for the same chapter', async scenario => {
    let state: ChapterReviewReadiness | null = scenario === 'standalone' ? null : readiness('missing', 'complete')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => { throw new Error('unconfirmed response') })
    const prepare = tool('story_compiler_prepare', async () => { state = { ...readiness('missing', 'complete'), compilationId: 'new-comp' }; return { output: '同章新编译' } }, false)
    mocks.tools = [check, prepare]
    queue(response('', [call('unknown', check.name, scenario === 'standalone' ? '{"chapterId":"c"}' : '{"compilationId":"comp"}'),
      call('prepare', prepare.name), call('new-alias', check.name, '{"compilationId":"new-comp","terminalState":{"exitState":{"action":"corrected candidate"}}}')]), response('检查结果尚未确认。'))
    await run('写下一章')
    expect(check.execute).toHaveBeenCalledOnce()
    expect(prepare.execute).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledOnce()
    const pending = (mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews: Array<{ callId: string; compilationId: string | null }> } }).checkpoint.pendingReviews
    expect(pending).toEqual([expect.objectContaining({ callId: 'unknown', compilationId: scenario === 'standalone' ? null : 'comp' })])
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.deferred', callId: 'new-alias', execution: 'not_dispatched' }))
  })
  it('keeps known continuity failures scoped to the reviewed body across three failures and a fourth new revision', async () => {
    let state = readiness('missing', 'complete', 1), checks = 0
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => {
      checks++
      if (checks < 4) { state = readiness('incomplete', 'complete', state.revision); return { outcome: 'failed', failureCode: 'CONTINUITY_EVIDENCE_UNLOCATED', output: '已返回但定位未完成' } }
      state = readiness('complete', 'complete', state.revision)
      return { output: '最终版本检查完成' }
    })
    const edit = tool('chapter_edit_range', async () => {
      state = readiness('stale', 'complete', state.revision + 1)
      return { output: '已按当前正文修正', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '章', before: `正文${state.revision - 1}`, after: `正文${state.revision}`, appliedDirectly: true, revision: state.revision } }
    }, false)
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); mocks.committedChapter.mockResolvedValue(true); return { output: '已提交' } }, false)
    mocks.tools = [check, edit, commit]
    queue(...[1, 2, 3].flatMap(n => [response('', [call(`check${n}`, check.name, '{"compilationId":"comp"}'), call(`repeat${n}`, check.name, '{"compilationId":"comp"}')]),
      response('', [call(`edit${n}`, edit.name, JSON.stringify({ chapterId: 'c', patches: [{ oldText: `正文${n}`, newText: `正文${n + 1}` }] }))])]), response('', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'continuity_validate')]), response('', [call('fresh-commit', commit.name, '{"compilationId":"comp"}')]), response('已完成。'))
    await run('写下一章')
    expect(checks).toBe(4)
    expect(edit.execute).toHaveBeenCalledTimes(3)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.deferred' && event.callId.startsWith('repeat'))).toHaveLength(3)
    expect((mocks.runs.get('run')?.usage as { checkpoint: { toolRestrictions?: unknown[] } }).checkpoint.toolRestrictions ?? []).toEqual([])
  })
  it('rechecks the current saved source on the next main turn after a known report failure without candidate credentials or renewed budgets', async () => {
    let state = readiness('missing', 'complete', 8), checks = 0
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => {
      checks++
      state = readiness(checks === 1 ? 'incomplete' : 'complete', 'complete', 8)
      return checks === 1 ? { outcome: 'failed', failureCode: 'CONTINUITY_REPORT_INCOMPLETE', output: '原终态证明错绑，原始响应和费用保留' }
        : { output: '原预算内的新候选已由持久化门禁核验' }
    })
    check.parameters = z.object({ compilationId: z.string() }).strict()
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); mocks.committedChapter.mockResolvedValue(true); return { output: '已提交' } }, false)
    mocks.tools = [check, commit]
    queue(response('', [call('bad-report', check.name, '{"compilationId":"comp"}')]),
      response('', [call('current-report', check.name, '{"compilationId":"comp"}'), call('commit', commit.name, '{"compilationId":"comp"}')]), response('已完成。'))
    await run('写下一章')
    expect(check.execute).toHaveBeenCalledTimes(2)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.call' && event.toolName === check.name)).toHaveLength(2)
    const checkpoint = (mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews?: unknown[]; resumeCount: number; compactionCount: number; writeProgress: number } }).checkpoint
    expect(checkpoint.pendingReviews ?? []).toEqual([])
    expect(checkpoint).toMatchObject({ resumeCount: 0, compactionCount: 0, writeProgress: 0 })
  })
  it.each(['CONTINUITY_EVIDENCE_UNLOCATED', 'CONTINUITY_REPORT_INCOMPLETE'])('%s clears the received pending call and allows an ordinary save without a second request and keeps the remaining batch', async failureCode => {
    let state = readiness('missing', 'complete')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => { state = readiness('incomplete', 'complete'); return { outcome: 'failed', failureCode, output: '已收到报告，证据尚未定位' } })
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '正文已保存，报告仍未完成' } }, false)
    const read = tool('chapter_read', async () => ({ output: '当前正文仍保留' }))
    mocks.tools = [check, commit, read]
    queue(response('', [call('check', check.name, '{"compilationId":"comp"}'), call('commit', commit.name, '{"compilationId":"comp"}'), call('read', read.name)]), response('报告尚未确认，正文保留。'))
    await run('写下一章')
    expect(check.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'commit', ok: true }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'check', ok: false, failureCode }))
    const checkpoint = (mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews?: unknown[]; toolRestrictions?: unknown[] } }).checkpoint
    expect(checkpoint.pendingReviews ?? []).toEqual([])
    expect(checkpoint.toolRestrictions ?? []).toEqual([])
  })
  it.each(['CONTINUITY_EVIDENCE_UNLOCATED', 'CONTINUITY_REPORT_INCOMPLETE'])('%s retains its current cause at legacy stagnant nine without resetting the checkpoint', async failureCode => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '检查当前章节并说明报告结果' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '检查当前章节并说明报告结果', taskSpec }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 172197, stagnantBatches: 8, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 3, readBaseline: 0, progressSignatures: ['read-range:' + JSON.stringify(['c', 'b'.repeat(64)]) + ':0-2502'],
      inputProtocolRecovery: { protocol: 2, key: 'a'.repeat(64) } }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 22, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint } })
    let state = readiness('missing', 'stale', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => { state = readiness('incomplete', 'stale', 4); return { outcome: 'failed', failureCode, output: '原始报告已保存，引用尚未确认' } })
    const read = tool('chapter_read', async () => ({ output: '保存的 r4 正文', observedChapterRange: { targetId: 'c', contentHash: 'b'.repeat(64), start: 0, end: 2502 } }))
    const commit = tool('chapter_bridge_commit', async () => ({ output: '当前正文保存状态已记录，报告仍未完成' }), false)
    mocks.tools = [check, read, commit]
    queue(response('', [call('check', check.name, '{"compilationId":"comp"}'), call('read', read.name), call('commit', commit.name, '{"compilationId":"comp"}')]),
      response('当前报告引用仍未确认；正文和真实失败报告保留，章节未提交。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节并说明报告结果', resume: true })
    expect(check.execute).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(events().at(-1), JSON.stringify(events().slice(-8))).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'check', ok: false, failureCode }))
    expect(events()).not.toContainEqual(expect.objectContaining({ type: 'error', code: 'run_failed' }))
    expect(events().some(event => event.type === 'text.final' && event.text.includes('连续多轮没有推进'))).toBe(false)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1070, checkpoint: {
      stagnantBatches: 9, writeProgress: 3, readProgress: 3, maxTurns: 1, tokenBudget: 500,
      inputProtocolRecovery: checkpoint.inputProtocolRecovery } })
    expect((mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews?: unknown[] } }).checkpoint.pendingReviews ?? []).toEqual([])
  })
  it('keeps a malformed terminal report pending without granting a new judgment at the stagnation boundary', async () => {
    const { runtimeJson } = await import('../../api/lib/agent/runtime-common.js')
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '检查当前章节并说明报告结果' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '检查当前章节并说明报告结果', taskSpec }
    const body = mocks.chapters[0].content, proofHash = 'd'.repeat(64)
    mocks.chapters[0].orderIndex = 20
    mocks.chapters[0].orderInVolume = 20
    mocks.chapters[0].revision = 4
    const candidate = terminalCandidateSchema.parse({ exitState: { action: '当前有据动作' } })
    const processing: NonNullable<ChapterReviewReadiness['terminalProcessing']> = { contractHash: 'a'.repeat(64), sourceHash: 'b'.repeat(64),
      content: body, previous: '前章有据正文', candidate, inherited: [{ proofHash, field: 'knowledge', claim: '已验证的旧事实' }],
      issues: [{ path: 'factCoverage.old', reason: 'report_contract_unresolved' }], recoveryGuidance: '原始处置仍未核验，不得自动通过。' }
    const evidence: NonNullable<ChapterReviewReadiness['progressEvidence']> = { taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c', orderIndex: 20,
      contentHash: runtimeJson({ content: body }).hash, phases: [] }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000, activeExecutionMs: 100,
      stagnantBatches: 3, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500, writeProgress: 3, writeBaseline: 0, readProgress: 3, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 12, startedAt: new Date(checkpoint.runStartedAt), usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint } })
    let state: ChapterReviewReadiness = readiness('missing', 'complete', 4), checks = 0
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => {
      if (++checks === 1) {
        state = { ...readiness('incomplete', 'complete', 4), progressEvidence: evidence,
          terminalReview: { state: 'unverified', unresolved: [{ path: 'factCoverage.old', verdict: 'unknown' }] }, terminalProcessing: processing }
        return { reviewCompleted: false, summary: '连续性报告已收到 · 终态待处理', output: processing.recoveryGuidance! }
      }
      expect(mocks.chat.mock.calls[1][0].messages.some((message: { content?: string | null }) => message.content?.includes('当前候选处理') && message.content.includes('原始处置仍未核验'))).toBe(true)
      expect(events().some(event => event.type === 'run.paused')).toBe(false)
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { stagnantBatches: 4, tokenBudget: 500, maxTurns: 1 } })
      state = { ...readiness('complete', 'complete', 4), progressEvidence: { ...evidence, phases: ['continuity', 'terminal', 'terminal_supported'] },
        terminalReview: { state: 'supported', unresolved: [] }, terminalProcessing: { ...processing, issues: [],
          candidate: terminalCandidateSchema.parse({ ...candidate, exitState: { ...candidate.exitState, knowledge: ['已验证的旧事实'] } }) } }
      return { reviewCompleted: true, output: '独立复核完成，终态得到支持' }
    })
    const commit = tool('chapter_bridge_commit', async () => {
      expect(state.terminalReview?.state).toBe('supported'); mocks.committedChapter.mockResolvedValue(true)
      state = { ...state, terminalCommitted: true, terminalProcessing: undefined }
      return { output: '终态已核验提交' }
    }, false)
    mocks.tools = [check, commit]
    queue(response('', [call('received-report', check.name, '{"compilationId":"comp"}')]),
      response('当前报告仍未取得完整处置，保留原始未知意见，章节尚未提交。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节并说明报告结果', resume: true })
    // A known completed request is not unknown billing. The malformed
    // report remains incomplete and cannot be certified by a prose summary.
    expect(check.execute).toHaveBeenCalledOnce(); expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
    expect(state.terminalReview?.unresolved).toEqual([{ path: 'factCoverage.old', verdict: 'unknown' }])
  })
  it.each(['current-decisions', 'business-unknown', 'unverified-report', 'hard-pass', 'missing-tool'] as const)(
    'admits only ordinary current-report decisions after paid application despite consumed feedback and stagnant seven: %s', async scenario => {
    const { runtimeJson } = await import('../../api/lib/agent/runtime-common.js')
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '修改本章' })
    mocks.currentOriginal = { prompt: '修改本章', taskSpec }
    mocks.chapters[0].revision = 4
    const body = mocks.chapters[0].content
    const requiredDecisions = [
      ...Array.from({ length: 4 }, (_, index) => ({ source: 'continuity' as const, reportId: 'authenticated-paid-whole', findingId: String(index) })),
      ...Array.from({ length: 11 }, (_, index) => ({ source: 'quality' as const, reportId: 'current-passed-quality', findingId: `quality-${index}` })),
    ]
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 7, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 11, readBaseline: 0, progressSignatures: [],
      reviewAttempts: ['comp:c:4:merged', 'original-full1-consumed'], consumedReviewDecisionFeedback: ['e'.repeat(64)], pendingReviews: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 30, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint } })
    let state: ChapterReviewReadiness = { ...readiness('complete', 'complete', 4), reviewProtocol: 1, decisionPending: true, continuityErrorCount: 4, requiredDecisions,
      decisionDetails: requiredDecisions.map(ref => ({ ...ref, evidence: body, explanation: 'This opinion requires actual current evidence review.',
        suggestion: 'Do not change facts merely to clear an opinion.', severity: 'error', disposition: 'pending' })),
      terminalReview: { state: 'unverified', currentResultVerified: true, deliveryEligible: false,
        unresolved: Array.from({ length: 6 }, (_, index) => ({ path: `historical.${index}`, verdict: 'unknown' })) },
      progressEvidence: { userId: 'user', novelId: 'novel', taskId: taskSpec.id, chapterId: 'c', orderIndex: 1,
        contentHash: runtimeJson({ content: body }).hash, phases: [] },
      terminalProcessing: { contractHash: runtimeJson(JSON.parse(JSON.stringify(taskSpec))).hash, sourceHash: 'a'.repeat(64),
        content: body, previous: 'An authenticated older chapter.', inherited: [], candidate: terminalCandidateSchema.parse({ exitState: { objects: ['The packet remains sealed.'] } }),
        issues: [{ path: 'historical.0', reason: 'unknown' }] } }
    if (scenario === 'business-unknown') { state.decisionPending = false; state.requiredDecisions = []; state.continuityErrorCount = 0 }
    if (scenario === 'unverified-report') state.terminalReview!.currentResultVerified = false
    if (scenario === 'hard-pass') state.mustPassPending = true
    mocks.reviewReadiness.mockImplementation(async () => state)
    const critic = tool('continuity_validate', async () => { throw Error('Consumed full1 cannot dispatch again') })
    const commit = tool('chapter_bridge_commit', async () => {
      expect(mocks.chat).toHaveBeenCalledOnce()
      state = { ...state, decisionPending: false, terminalCommitted: true,
        terminalReview: { ...state.terminalReview!, deliveryEligible: true }, terminalProcessing: undefined }
      mocks.committedChapter.mockResolvedValue(true)
      return { output: 'The actual current report decisions and bridge were saved.',
        requiredResult: { targetId: 'c', contentHash: persistedContentHash(body) } }
    }, false)
    mocks.tools = scenario === 'missing-tool' ? [critic] : [critic, commit]
    mocks.chat.mockImplementationOnce(async request => {
      expect(events().filter(event => event.type === 'run.paused')).toEqual([])
      expect(request.model).toBe('selected-current-model')
      if (scenario !== 'business-unknown') expect(request.messages.some((message: { content?: string | null }) => message.content?.includes('authenticated-paid-whole'))).toBe(true)
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { stagnantBatches: 7,
        reviewAttempts: checkpoint.reviewAttempts, consumedReviewDecisionFeedback: checkpoint.consumedReviewDecisionFeedback } })
      return response('', [call('ordinary-retained-decision', commit.name, JSON.stringify({ compilationId: 'comp', retainedFindings: requiredDecisions.map(ref =>
        ({ ...ref, reason: 'The full current evidence does not justify changing the manuscript; preserve this independent opinion for the author.' })) }))])
    })
    mocks.chat.mockImplementationOnce(async request => {
      if (scenario !== 'missing-tool') {
        const deliveryMessage = request.messages.find(message => message.content?.includes('[当前已核验交付'))
        expect(deliveryMessage?.content).toContain('这些章节已真实提交')
        expect(deliveryMessage?.content).not.toContain(body)
      }
      return response('本章延续人物的选择，让后续线索逐步展开。')
    })
    // The loop-only suite supplies its existing explicit committed-delivery
    // stub; the supplement PostgreSQL case proves the real bridge/delivery.
    const writing = await import('../../api/lib/agent/writing-scope.js')
    const delivery = vi.spyOn(writing, 'readCompletedWritingDelivery').mockImplementation((tx, subject) => writing.readCompletedWritingPresentation(tx, subject))
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '修改本章', resume: true })
    } finally { delivery.mockRestore() }
    if (scenario === 'missing-tool') {
      expect(commitEffect(commit)).not.toHaveBeenCalled()
      expect(critic.execute).not.toHaveBeenCalled()
      expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'ordinary-retained-decision', ok: false }))
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1070, checkpoint: { tokenBudget: 500,
        reviewAttempts: checkpoint.reviewAttempts, consumedReviewDecisionFeedback: checkpoint.consumedReviewDecisionFeedback } })
      expect(mocks.fixtureBudgetExhaustions).toBe(scenario === 'hard-pass' ? 1 : 0)
      expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
      expect(mocks.chapters[0].content).toBe(body)
      return
    }
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(critic.execute).not.toHaveBeenCalled()
    expect(state.terminalReview?.unresolved?.every(item => item.verdict === 'unknown')).toBe(true)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: '已完成第1章。\n\n本章延续人物的选择，让后续线索逐步展开。' }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'ordinary-retained-decision', ok: true }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { reviewAttempts: expect.arrayContaining(checkpoint.reviewAttempts),
      consumedReviewDecisionFeedback: checkpoint.consumedReviewDecisionFeedback } })
  })
  it('does not attribute a previous revision failure to the current incomplete review', async () => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 22, startedAt: new Date(Date.now() - 1000), usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050,
      checkpoint: { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now(), activeExecutionMs: 100,
        stagnantBatches: 8, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500, readProgress: 3, readBaseline: 0, writeProgress: 3, writeBaseline: 0, progressSignatures: [] } } })
    let state = readiness('missing', 'stale', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => { state = readiness('incomplete', 'stale', 5); return { outcome: 'failed', failureCode: 'CONTINUITY_REPORT_INCOMPLETE', output: '旧版报告无效' } })
    mocks.tools = [check]
    queue(response('', [call('check', check.name, '{"compilationId":"comp"}')]))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(events().some(event => event.type === 'text.final' && event.text.includes('本章连续性复核尚未完成：'))).toBe(false)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'check', ok: false, failureCode: 'CONTINUITY_REPORT_INCOMPLETE' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
  })
  it('settles only a confirmed offline no-request stale receipt without progress or a new retry allowance', async () => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '检查当前章节并说明报告结果' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '检查当前章节并说明报告结果', taskSpec }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 172197, stagnantBatches: 8, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 3, readBaseline: 0,
      progressSignatures: ['read-range:' + JSON.stringify(['c', 'b'.repeat(64)]) + ':0-2502'], inputProtocolRecovery: { protocol: 2, key: 'a'.repeat(64) } }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 22, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint } })
    let state = readiness('missing', 'stale', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    let checked = 0
    const check = tool('continuity_validate', async () => { const reviewedRevision = checked++ === 0 ? 4 : 5; state = readiness('incomplete', 'stale', 5); return { outcome: 'failed', failureCode: 'CONTINUITY_INPUT_STALE',
      output: '正文在离线恢复前发生变化，未发起新模型检查', reviewRequestFinished: { version: 1, chapterId: 'c', revision: reviewedRevision, contentHash: 'b'.repeat(64) } } })
    const read = tool('chapter_read', async () => ({ output: '已核对的旧正文仍保留', observedChapterRange: { targetId: 'c', contentHash: 'b'.repeat(64), start: 0, end: 2502 } }))
    const commit = tool('chapter_bridge_commit', async () => ({ output: '不能提交' }), false)
    mocks.tools = [check, read, commit]
    queue(response('', [call('offline-check', check.name, '{"compilationId":"comp"}'), call('read', read.name)]),
      response('当前正文在恢复期间发生变化，报告未完成，章节未提交。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节并说明报告结果', resume: true })
    expect(check.execute).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.result' && event.toolName === check.name).map(event => event.reviewRequestFinished?.revision)).toEqual([4])
    expect(read.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(events().at(-1), JSON.stringify(events().slice(-8))).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    const saved = (mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews?: unknown[]; reviewAttempts: string[] } }).checkpoint
    expect(saved.pendingReviews ?? []).toEqual([])
    expect(saved.reviewAttempts).toContain('comp:c:4:continuity_validate:protocol8')
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1070, checkpoint: {
      stagnantBatches: 9, readProgress: 3, writeProgress: 3, tokenBudget: 500, maxTurns: 1, inputProtocolRecovery: checkpoint.inputProtocolRecovery } })
  })
  it.each(['restored', 'proof-lost', 'no-author', 'no-proof'] as const)('lets an actual current-ID call interpret a returned report while old author/proof aliases do not grant a phase: %s', async scenario => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '检查当前章节并说明报告结果' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '检查当前章节并说明报告结果', taskSpec }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 172197, stagnantBatches: 9, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 3, readBaseline: 0,
      progressSignatures: ['read-range:' + JSON.stringify(['c', 'b'.repeat(64)]) + ':0-2502'], inputProtocolRecovery: { protocol: 2, key: 'a'.repeat(64) } }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 23, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint } })
    const key = 'continuity-author-recovery:' + 'c'.repeat(64)
    if (scenario !== 'no-author') mocks.continuedContinuity.mockResolvedValue([['comp:c:4:continuity_validate:protocol8', key]])
    if (scenario !== 'no-proof') mocks.offlineContinuity.mockResolvedValue({ chapter: { id: 'c', revision: 4, content: '原文' }, coverage: { contentHash: 'b'.repeat(64) },
      validationHash: 'd'.repeat(64), audit: { admissionKey: key } } as never)
    Object.assign(mocks.chapters[0], { orderIndex: 20, orderInVolume: 20, revision: 4 })
    let state = readiness('incomplete', 'stale', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => {
      if (scenario === 'proof-lost') return { outcome: 'failed', failureCode: 'CONTINUITY_INPUT_STALE', output: '恢复证明改变，没有新模型请求',
        reviewRequestFinished: { version: 1, chapterId: 'c', revision: 4, contentHash: 'b'.repeat(64) } }
      state = { ...readiness('complete', 'stale', 4), continuityErrorCount: 4, progressEvidence: {
        taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c', orderIndex: 20, contentHash: persistedContentHash(mocks.chapters[0].content), phases: ['continuity'] } }
      return { output: '原报告4条意见完整恢复；正文与费用未改' }
    })
    const read = tool('chapter_read', async () => ({ output: '已读的 r4 正文', observedChapterRange: { targetId: 'c', contentHash: 'b'.repeat(64), start: 0, end: 2502 } }))
    mocks.tools = [check, read]
    queue(response('', [call('current-report', check.name, '{"compilationId":"comp"}'), call('repeat-read', read.name, '{"chapterId":"c"}')]))
    if (scenario !== 'proof-lost') queue(response('4条意见仍待处理，质量检查仍缺失。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节并说明报告结果', resume: true })
    expect(check.execute).toHaveBeenCalledWith(expect.objectContaining({ callId: 'current-report' }), { compilationId: 'comp' })
    expect(check.execute).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(mocks.continuedContinuity).not.toHaveBeenCalled()
    expect(mocks.offlineContinuity).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'current-report', ok: scenario !== 'proof-lost' }))
    if (scenario !== 'proof-lost') {
      expect(state).toMatchObject({ continuity: 'complete', continuityErrorCount: 4, quality: 'stale' })
      expect(mocks.chat.mock.calls.some(([request]) => request.messages.some(message => message.role === 'tool' && message.content?.includes('原报告4条意见')))).toBe(true)
    } else expect(state.continuity).toBe('incomplete')
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: scenario === 'proof-lost' ? 1060 : 1070, checkpoint: {
      tokenBudget: 500, maxTurns: 1, writeProgress: 3, inputProtocolRecovery: checkpoint.inputProtocolRecovery } })
    expect(mocks.fixtureBudgetExhaustions).toBe(scenario === 'proof-lost' ? 1 : 0)
    expect((mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews?: unknown[] } }).checkpoint.pendingReviews ?? []).toEqual([])
    expect(events().some(event => event.type === 'run.finished' && event.status === 'succeeded')).toBe(scenario !== 'proof-lost')
  })
  it('keeps a bad wait as a failed observation while the next authorized call in the batch executes', async () => {
    const wait = tool('task_wait', async () => ({ outcome: 'failed', failureCode: 'TASK_WAIT_TARGET_NOT_FOUND', output: '任务身份不是窗口编号；当前任务没有派生窗口' }))
    const reader = tool('chapter_read', async () => ({ output: '当前目标的实际正文证据' }))
    mocks.tools = [wait, reader]
    queue(response('', [call('bad', wait.name, '{"sessionIds":["task-spec-id"]}'), call('next', reader.name)]), response('核对完成。'))
    await run('核对当前正文')
    expect(reader.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', toolName: 'task_wait', ok: false, failureCode: 'TASK_WAIT_TARGET_NOT_FOUND' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('does not promote an inline child prerequisite receipt to parent workflow progress', async () => {
    const prepare = tool('story_compiler_prepare', async () => ({ output: '准备已保存',
      workflowMilestone: { version: 1, userId: 'user', novelId: 'novel', runId: 'run', targetOrderIndex: 20, phase: 'prepare' } }), false)
    const outcome = await handleToolCall(call('child', prepare.name), [prepare], { ...context(), inlineChild: true }, { emit: mocks.emit } as never, 'message', 'run')
    expect(outcome.part.status).toBe('success')
    expect(outcome.workflowMilestone).toBeUndefined()
    expect(outcome.requiredResult).toBeUndefined()
  })
  it('resumes a stagnant next-chapter task through first prerequisites and a saved body without resetting cumulative usage', async () => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 6, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 1, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 10, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 524000, completionTokens: 51, totalTokens: 524051, checkpoint } })
    const milestone = (phase: 'prepare' | 'scenes') => ({ version: 1 as const, userId: 'user', novelId: 'novel', runId: 'run', targetOrderIndex: 20, phase })
    let body = ''
    const prepare = tool('story_compiler_prepare', async () => ({ output: '真实目标20准备已保存', workflowMilestone: milestone('prepare') }), false)
    const scene = tool('scene_task_build', async () => ({ output: '真实场景已保存', workflowMilestone: milestone('scenes') }), false)
    const write = tool('chapter_write', async () => { expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { writeProgress: 0, stagnantBatches: 0 } }); body = '第20章的实际正文'; return { output: '正文已保存',
      display: { kind: 'chapterDiff', chapterId: 'new20', chapterTitle: '第20章', before: '', after: body, appliedDirectly: true } } }, false)
    const commit = tool('chapter_bridge_commit', async () => { expect(body).toBe('第20章的实际正文'); mocks.committedChapter.mockResolvedValue(true); return { output: '终态已保存', requiredResult: { targetId: 'new20', contentHash: 'a'.repeat(64) } } }, false)
    mocks.tools = [prepare, scene, write, commit]
    queue(response('', [call('p', prepare.name)]), response('', [call('s', scene.name)]), response('', [call('w', write.name)]), response('', [call('c', commit.name)]), response('已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(write.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 524101, checkpoint: { tokenBudget: 500, maxTurns: 1, readProgress: 1, writeProgress: 2, stagnantBatches: 0 } })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('recovers an old saved preparation before the first read turn and then writes the actual next chapter', async () => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 6, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 1, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 10, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 524000, completionTokens: 51, totalTokens: 524051, checkpoint } })
    const milestone = (phase: 'prepare' | 'scenes'): WritingWorkflowMilestone => ({
      version: 1, userId: 'user', novelId: 'novel', runId: 'run', targetOrderIndex: 20, phase,
    })
    mocks.savedWorkflow.mockResolvedValue([milestone('prepare')])
    const preparedKey = `workflow:${JSON.stringify(['user', 'novel', taskSpec.id, 20, 'prepare'])}`
    const read = tool('chapter_bridge_get', async () => {
      expect(mocks.runs.get('run')?.usage).toMatchObject({
        checkpoint: { writeProgress: 0, readProgress: 1, stagnantBatches: 0, progressSignatures: [preparedKey] } })
      return { output: '真实已保存的编译准备，尚无场景和正文' }
    })
    const scene = tool('scene_task_build', async () => {
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { writeProgress: 0, stagnantBatches: 1 } })
      return { output: '场景已保存', workflowMilestone: milestone('scenes') }
    }, false)
    let body = ''
    const write = tool('chapter_write', async () => {
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { writeProgress: 0, stagnantBatches: 0 } })
      body = '第20章真实新正文'
      return { output: '正文已保存', display: { kind: 'chapterDiff', chapterId: 'new20', chapterTitle: '第20章', before: '', after: body, appliedDirectly: true } }
    }, false)
    const commit = tool('chapter_bridge_commit', async () => {
      expect(body).toBe('第20章真实新正文')
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '终态已提交', requiredResult: { targetId: 'new20', contentHash: 'b'.repeat(64) } }
    }, false)
    mocks.tools = [read, scene, write, commit]
    mocks.chat.mockImplementationOnce(async () => {
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 524051,
        checkpoint: { writeProgress: 0, readProgress: 1, stagnantBatches: 0, progressSignatures: [preparedKey] } })
      return response('', [call('read', read.name)])
    })
    queue(response('', [call('scene', scene.name)]),
      response('', [call('write', write.name)]), response('', [call('commit', commit.name)]), response('已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(read.execute).toHaveBeenCalledOnce()
    expect(write.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 524101,
      checkpoint: { tokenBudget: 500, maxTurns: 1, writeProgress: 2, readProgress: 1, stagnantBatches: 0 } })
  })

  it.each(['credited', 'missing', 'foreign'] as const)('keeps %s preparation observations separate from actual current scene prerequisites', async state => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const key = `workflow:${JSON.stringify(['user', 'novel', taskSpec.id, 20, 'prepare'])}`
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 6, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: state === 'credited' ? [key] : [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 10, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 100, completionTokens: 0, totalTokens: 100, checkpoint } })
    mocks.savedWorkflow.mockResolvedValue(state === 'missing' ? [] : [{ version: 1, userId: state === 'foreign' ? 'foreign' : 'user',
      novelId: 'novel', runId: 'run', targetOrderIndex: 20, phase: 'prepare' }])
    const read = tool('chapter_bridge_get', async () => ({ output: '只读取状态不能创造新的准备或正文进度' }))
    const scene = tool('scene_task_build', async () => {
      // An audit milestone is neither a current compilation nor scene input.
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 120,
        checkpoint: { writeProgress: 0, stagnantBatches: 7 } })
      throw new DataAccessError(409, 'TOOL_COMPILER_REQUIRED', '当前编译不存在，未保存场景或写入正文。')
    }, false)
    mocks.tools = [read, scene]
    queue(response('', [call('read', read.name)]), response('', [call('scene', scene.name)]))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(scene.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'scene', ok: false, failureCode: 'TOOL_COMPILER_REQUIRED' }))
    expect(mocks.chapters[0].content).toBe('当前章节正文')
    expect(await mocks.committedChapter()).toBe(false)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 120,
      checkpoint: { tokenBudget: 500, maxTurns: 1, writeProgress: 0, readProgress: 0, stagnantBatches: 8,
        progressSignatures: state === 'credited' ? [key] : [] } })
  })

  it('does not let a repeated preparation receipt or prose complete a chapter or erase persisted stagnation', async () => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const signature = `workflow:${JSON.stringify(['user', 'novel', taskSpec.id, 20, 'prepare'])}`
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [signature] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 10, startedAt: new Date(checkpoint.runStartedAt), usage: { promptTokens: 100, completionTokens: 0, totalTokens: 100, checkpoint } })
    const prepare = tool('story_compiler_prepare', async () => ({ output: '新编号/新摘要，同一目标',
      workflowMilestone: { version: 1, userId: 'user', novelId: 'novel', runId: 'run', targetOrderIndex: 20, phase: 'prepare' } }), false)
    mocks.tools = [prepare]
    queue(response('本章已完成', [call('p', prepare.name)]))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(prepare.execute).toHaveBeenCalledOnce()
    expect(await mocks.committedChapter()).toBe(false)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 110, checkpoint: { writeProgress: 0, stagnantBatches: 5 } })
  })
  it('lets the model read existing opinions and decide an edit without an implicit critic', async () => {
    let state = { ...readiness('complete', 'complete'), qualityCandidateCount: 2 }
    mocks.reviewReadiness.mockImplementation(async () => state)
    mocks.reviewProbe.mockResolvedValue({ open: true })
    const edit = tool('chapter_edit_range', async () => { state = { ...state, qualityCandidateCount: 0 }; return { output: '候选已处理或明确留置' } }, false)
    const critic = tool('quality_analyze', async () => ({ output: '不应再次检查' }))
    const read = tool('chapter_bridge_get', async () => ({ output: '当前报告仍有意见。可用retainedFindings记录真实保留理由，保存不表示意见已解决。' }))
    const commit = tool('chapter_bridge_commit', async () => { expect(state.qualityCandidateCount).toBe(0); mocks.committedChapter.mockResolvedValue(true); return { output: '终态已提交' } }, false)
    mocks.tools = [read, edit, critic, commit]
    const proposed = { ...response('', [call('read-opinions', read.name, '{"compilationId":"comp"}')]), reasoning: '必须原样保留的原生思考；不是意见已处理证明' }
    queue(proposed, response('', [call('merged', edit.name, '{"chapterId":"c"}')]),
      response('', [call('commit', commit.name, '{"compilationId":"comp"}')]), response('已保存。'))
    await run('写下一章')
    expect(edit.execute).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(critic.execute).not.toHaveBeenCalled()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(events()).not.toContainEqual(expect.objectContaining({ type: 'text.final', text: '正在核对检查意见的处理结果。' }))
    const history = mocks.chat.mock.calls[1][0].messages
    expect(history.some((message: { content?: string }) => message.content === '全部审美建议已经应用。')).toBe(false)
    expect(history.some((message: { reasoning?: string }) => message.reasoning === proposed.reasoning)).toBe(true)
    expect(history.some((message: { content?: string }) => message.content?.includes('retainedFindings'))).toBe(true)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('lets the model read actual report references and save its explicit retained reasons in one effect', async () => {
    const ref = { source: 'quality' as const, reportId: 'current-report', findingId: 'current-advice' }
    const retained = [{ ...ref, reason: '保留此处人物动作的节奏；当前一句没有重复解释，不以留置冒充修复。' }]
    let state = { ...readiness('complete', 'complete'), qualityCandidateCount: 1, decisionPending: true, requiredDecisions: [ref] }
    mocks.reviewReadiness.mockImplementation(async () => state)
    const reader = tool('chapter_bridge_get', async () => ({ output: '当前真实意见：' + JSON.stringify([ref]) }))
    const edit = tool('chapter_edit_range', async () => { throw Error('Reasoned retention does not edit the manuscript') }, false)
    const commit = tool('chapter_bridge_commit', async (_ctx, args) => {
      expect((args as { retainedFindings: unknown }).retainedFindings).toEqual(retained)
      state = { ...state, qualityCandidateCount: 0, decisionPending: false }
      mocks.committedChapter.mockResolvedValue(true); return { output: '当前报告留置已记录，章节已提交。' }
    }, false)
    mocks.tools = [reader, edit, commit]
    const before = structuredClone(mocks.chapters)
    queue(response('', [call('read-current-report', reader.name, '{"compilationId":"comp"}')]),
      response('', [call('retained-commit', commit.name, JSON.stringify({ compilationId: 'comp', retainedFindings: retained }))]), response('已保存，建议明确保留。'))
    await run('写下一章')
    expect(reader.execute).toHaveBeenCalledOnce(); expect(edit.execute).not.toHaveBeenCalled(); expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.chapters).toEqual(before)
    expect(events().filter(event => event.type === 'tool.call').map(event => event.toolName)).toEqual(['chapter_bridge_get', 'chapter_bridge_commit'])
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'retained-commit', ok: true }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('does not introduce chapter review reads into a conversation tool batch', async () => {
    mocks.reviewReadiness.mockRejectedValue(new Error('A conversation must not read an old compilation'))
    queue(response('', [call('read', 'chapter_read')]), response('你好。'))
    await run('你好')
    expect(mocks.reviewReadiness).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['CONTINUITY_INPUT_STALE', 'CHAPTER_NOT_FOUND'])('treats %s during optional progress observation as no progress, not an internal failure', async code => {
    mocks.reviewReadiness.mockRejectedValueOnce(new DataAccessError(409, code, '目标已变化'))
    mocks.committedChapter.mockResolvedValue(true)
    queue(response('', [call('read', 'chapter_read')]), response('正文已保存。'))
    await run('写下一章')
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['persisted', 'live'] as const)('counts %s current quality progress at stagnant four and lets the writer handle findings', async source => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const evidence = { taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c', orderIndex: 50,
      contentHash: 'a'.repeat(64), phases: ['quality'] as Array<'quality' | 'decision'> }
    let state: ChapterReviewReadiness = source === 'persisted'
      ? { ...readiness('complete', 'complete'), qualityCandidateCount: 6, decisionPending: true, progressEvidence: evidence }
      : readiness('complete', 'missing')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 2, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 5, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 329762, completionTokens: 0, totalTokens: 329762, checkpoint } })
    const critic = tool('quality_analyze', async () => {
      state = { ...readiness('complete', 'complete'), qualityCandidateCount: 6, decisionPending: true, progressEvidence: evidence }
      return { output: '当前版本检查完成，6条意见待处理' }
    })
    const retain = tool('chapter_edit_range', async () => {
      state = { ...state, decisionPending: false, progressEvidence: { ...evidence, phases: ['quality', 'decision'] } }
      return { output: '已核对六条意见并保存绑定当前版本的留置理由，正文不变' }
    }, false)
    const commit = tool('chapter_bridge_commit', async () => {
      expect(state.decisionPending).toBe(false)
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '终态已提交' }
    }, false)
    mocks.tools = [critic, retain, commit]
    if (source === 'live') queue(response('', [call('current-quality', critic.name, '{"compilationId":"comp"}')]))
    queue(response('', [call('retain', retain.name, '{"chapterId":"c"}')]),
      response('', [call('commit', commit.name, '{"compilationId":"comp"}')]), response('已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(critic.execute).toHaveBeenCalledTimes(source === 'live' ? 1 : 0)
    expect(retain.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: 500, maxTurns: 1, writeProgress: 2, resumeCount: 0 } })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('completes missing current checks and the actual effect from explicit model calls before commit', async () => {
    let state = readiness('complete', 'missing')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const critic = tool('quality_analyze', async () => { state = readiness('complete', 'complete'); return { output: '当前版本检查完成' } })
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); mocks.committedChapter.mockResolvedValue(true); return { output: '提交完成' } }, false)
    mocks.tools = [critic, commit]
    queue(response('', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'quality_analyze')]), response('正文已保存，检查完成。'))
    await run('写下一章')
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.call').map(event => event.toolName)).toEqual(['quality_analyze', 'chapter_bridge_commit'])
    const history = mocks.chat.mock.calls[1][0].messages
    const review = events().find(event => event.type === 'tool.call' && event.toolName === 'quality_analyze')
    expect(review).toMatchObject({ args: { compilationId: 'comp' } })
    expect(critic.execute).toHaveBeenCalledWith(expect.objectContaining({ callId: expect.stringMatching(/^explicit_review_/u) }), { compilationId: 'comp' })
    expect(history.filter((message: { role: string; toolCalls?: unknown[] }) => message.role === 'assistant' && message.toolCalls?.length).flatMap((message: { toolCalls: Array<{ id: string }> }) => message.toolCalls.map(item => item.id)))
      .toEqual(['explicit_review_commit_0', 'commit'])
    expect(history.filter((message: { role: string }) => message.role === 'tool').map((item: { toolCallId: string }) => item.toolCallId)).toEqual([review!.callId, 'commit'])
    expect(history.find((message: { role: string; toolCallId?: string }) => message.role === 'tool' && message.toolCallId === 'commit')?.content).toContain('提交完成')
    expect(events().filter(event => event.type === 'tool.result').map(event => [event.toolName, event.ok])).toEqual([['quality_analyze', true], ['chapter_bridge_commit', true]])
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('does not dispatch a missing check merely to save the current manuscript', async () => {
    let state = readiness('complete', 'missing')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const critic = tool('quality_analyze', async () => { state = readiness('complete', 'complete'); return { output: '检查完成' } })
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '提交完成' } }, false)
    mocks.tools = [critic, commit]
    queue(response('', [call('commit', commit.name, '{"compilationId":"comp"}')]), response('正文已保存，检查尚未请求。'))
    await run('写下一章')
    expect(critic.execute).not.toHaveBeenCalled()
    expect(state.quality).toBe('missing')
    const parts = mocks.persist.mock.calls.flatMap(([input]) => (input as { create?: { parts?: Array<{ type: string; text?: string }> }; data?: { parts?: Array<{ type: string; text?: string }> } }).create?.parts ?? [])
    expect(parts.some(part => part.text === '已完成全部质量检查。')).toBe(false)
    expect(parts.some(part => part.text === '正文已保存，正在完成当前版本的必要检查。')).toBe(false)
    expect(events()).not.toContainEqual(expect.objectContaining({ type: 'text.final', text: '正文已保存，正在完成当前版本的必要检查。' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('saves an authorized patch after rename and reviews only the final saved revision before commit', async () => {
    let state = readiness('complete', 'complete')
    mocks.reviewReadiness.mockImplementation(async () => state)
    mocks.reviewProbe.mockResolvedValue({ open: false, code: 'REVIEW_REPAIR_RECHECK_REQUIRED', message: '旧报告不是当前版本' })
    const rename = tool('chapter_rename', async () => { state = readiness('stale', 'complete', 4); return { output: '标题已更新' } }, false)
    const check = tool('continuity_validate', async () => { state = readiness('complete', state.quality, state.revision); return { output: '当前版本检查完成' } })
    const quality = tool('quality_analyze', async () => { state = readiness(state.continuity, 'complete', state.revision); return { output: '当前质量检查完成' } })
    const edit = tool('chapter_edit_range', async () => { expect(state.continuity).toBe('stale'); state = readiness('stale', 'stale', 5); return { output: '局部修订已保存' } }, false)
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); expect(state.revision).toBe(5); mocks.committedChapter.mockResolvedValue(true); return { output: '提交完成' } }, false)
    mocks.tools = [rename, check, quality, edit, commit]
    queue(response('', [call('rename', rename.name), call('old-edit', edit.name, '{"chapterId":"c"}')]),
      response('', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'continuity_validate', 'quality_analyze')]), response('已保存。'))
    await run('写下一章')
    expect(check.execute).toHaveBeenCalledOnce()
    expect(edit.execute).toHaveBeenCalledOnce()
    expect(quality.execute).toHaveBeenCalledOnce()
    expect(events().some(event => event.type === 'tool.call' && event.callId === 'old-edit')).toBe(true)
    expect(events().filter(event => event.type === 'tool.call').map(event => event.toolName)).toEqual(['chapter_rename', 'chapter_edit_range', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit'])
  })
  it('permits successive partial and full edits without interposed paid checks, then checks the final revision', async () => {
    let state = readiness('complete', 'missing')
    mocks.reviewReadiness.mockImplementation(async () => state)
    mocks.reviewProbe.mockImplementation(async () => state.ready ? { open: true } : { open: false, code: 'REVIEW_REPAIR_RECHECK_REQUIRED', message: '尚缺当前检查' })
    const check = tool('continuity_validate', async () => { state = readiness('complete', state.quality, state.revision); return { output: '连续性完成' } })
    const quality = tool('quality_analyze', async () => { state = readiness(state.continuity, 'complete', state.revision); return { output: '质量报告已保存，含另一条建议' } })
    const edit = tool('chapter_edit_range', async () => { state = readiness('stale', 'stale', state.revision + 1); return { output: '局部修订已保存', semanticTransition: { targetId: 'c', beforeHash: String(state.revision - 1).repeat(64), afterHash: String(state.revision).repeat(64) } } }, false)
    const write = tool('chapter_write', async () => { expect(check.execute).not.toHaveBeenCalled(); expect(quality.execute).not.toHaveBeenCalled(); state = readiness('stale', 'stale', state.revision + 1); return { output: '最终修订保存', semanticTransition: { targetId: 'c', beforeHash: String(state.revision - 1).repeat(64), afterHash: String(state.revision).repeat(64) } } }, false)
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); mocks.committedChapter.mockResolvedValue(true); return { output: '终态保存' } }, false)
    mocks.tools = [check, quality, edit, write, commit]
    queue(response('开始修改第一条。', [call('old-part', edit.name, '{"chapterId":"c"}')]),
      response('', [call('next-part', edit.name, '{"chapterId":"c","oldText":"第二处","newText":"已修改"}')]),
      response('', [call('merged', write.name, '{"chapterId":"c"}')]),
      response('检查已通过，提交终态。', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'continuity_validate', 'quality_analyze')]), response('已保存。'))
    await run('写下一章')
    expect(edit.execute).toHaveBeenCalledTimes(2)
    expect(write.execute).toHaveBeenCalledOnce()
    expect(state.revision).toBe(6)
    expect(check.execute).toHaveBeenCalledOnce()
    expect(quality.execute).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.call').map(event => event.toolName)).toEqual([
      'chapter_edit_range', 'chapter_edit_range', 'chapter_write', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit',
    ])
    const saved = mocks.persist.mock.calls.flatMap(([input]) => (input as { create?: { parts?: AgentMessagePart[] } }).create?.parts ?? [])
    expect(saved.filter(part => part.type === 'tool-call').map(part => part.type === 'tool-call' && part.toolName)).toEqual([
      'chapter_edit_range', 'chapter_edit_range', 'chapter_write', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit',
    ])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('continues final-version checks after the old three-check count instead of manufacturing limited delivery', async () => {
    let state = { ...readiness('stale', 'stale'), continuityExhausted: true }
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => { state = { ...readiness('complete', 'stale'), continuityExhausted: false }; return { output: '第四次最终版本检查完成' } })
    const critic = tool('quality_analyze', async () => { state = readiness('complete', 'complete'); return { output: '质量检查已保存' } })
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '当前版本终态提交' } }, false)
    const reader = tool('chapter_read', async () => ({ output: '同批独立读取完成' }))
    mocks.tools = [check, critic, commit, reader]
    queue(response('', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'continuity_validate', 'quality_analyze'), call('remaining-read', reader.name)]), response('正文已保存。'))
    await run('写下一章')
    expect(check.execute).toHaveBeenCalledOnce()
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(reader.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.assertLimitedDelivery).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed' })
  })
  it.each(['QUALITY_REPORT_INCOMPLETE', 'QUALITY_EVIDENCE_UNLOCATED'])('keeps %s local through commit preflight and executes the remaining batch', async failureCode => {
    let state = readiness('complete', 'missing')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const critic = tool('quality_analyze', async () => { state = readiness('complete', 'incomplete'); return { outcome: 'failed', failureCode, output: '该报告已确认无效' } })
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '正文已保存，检查不完整' } }, false)
    const reader = tool('chapter_read', async () => ({ output: '独立读取已完成' }))
    mocks.tools = [critic, commit, reader]
    queue(response('', [call('quality', critic.name, '{"chapterId":"c"}')]),
      response('', [call('commit', commit.name, '{"compilationId":"comp"}'), call('read', reader.name)]), response('正文保留，质量检查受限。'))
    await run('写下一章')
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(reader.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(events().filter(event => event.type === 'tool.result' && event.toolName === 'quality_analyze')).toEqual([
      expect.objectContaining({ ok: false, failureCode }),
    ])
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
    expect(mocks.runs.get('run')?.usage.checkpoint.toolRestrictions ?? []).toEqual([])
    expect(state.quality).toBe('incomplete')
  })
  it('keeps an independent batch read after an explicitly requested assessment fails', async () => {
    let state = readiness('complete', 'missing')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const critic = tool('quality_analyze', async () => { state = readiness('complete', 'incomplete'); return { outcome: 'failed', failureCode: 'QUALITY_EVIDENCE_UNLOCATED', output: '一条证据未定位' } })
    const commit = tool('chapter_bridge_commit', async () => ({ output: '不得提交' }), false)
    const reader = tool('chapter_read', async () => ({ output: '独立读取' }))
    mocks.tools = [critic, commit, reader]
    queue(response('', [call('explicit-check', critic.name, '{"compilationId":"comp"}'), call('independent', reader.name)]), response('正文保留，检查尚未完成。'))
    await run('检查当前章节并说明报告结果')
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(reader.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', toolName: 'quality_analyze', callId: 'explicit-check', ok: false, failureCode: 'QUALITY_EVIDENCE_UNLOCATED' }))
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('recovers a received old format failure, handles its finding, checks the edited revision and actually commits', async () => {
    let state = readiness('complete', 'incomplete')
    const order: string[] = []
    mocks.reviewReadiness.mockImplementation(async () => state)
    mocks.qualityRecovery.mockResolvedValue({ version: 1, key: 'a'.repeat(64), taskId: 'task', reportId: 'old-report', chapterId: 'c',
      chapterRevision: state.revision, compilationId: 'comp', contextHash: 'b'.repeat(64), evidenceHash: 'c'.repeat(64) })
    const oldKey = `comp:c:${state.revision}:quality_analyze`
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 1, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [], reviewAttempts: [oldKey],
      toolRestrictions: ['comp', 'c'].map(target => ({ action: 'quality_analyze', target, code: 'QUALITY_REPORT_INCOMPLETE', reason: '已知格式故障' })) }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 11, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 723000, completionTokens: 893, totalTokens: 723893, checkpoint } })
    const critic = tool('quality_analyze', async () => {
      order.push(`quality:r${state.revision}`)
      state = { ...readiness('complete', 'complete', state.revision), qualityCandidateCount: order.length === 1 ? 1 : 0, decisionPending: order.length === 1,
        requiredDecisions: order.length === 1 ? [{ source: 'quality', reportId: 'current-r3', findingId: 'repetition' }] : [] }
      return { output: '完整报告已保存，已知格式错误恢复。' }
    })
    const bridge = tool('chapter_bridge_get', async () => { order.push('finding'); return { output: '当前报告有一条有依据的重复解释建议，Writer须处理。' } })
    const edit = tool('chapter_edit_range', async () => {
      order.push('edit')
      state = readiness('stale', 'missing', state.revision + 1)
      return { output: '已删除有证据的重复解释。', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '天光',
        before: '他攥紧枪杆。他用力攥紧枪杆。', after: '他攥紧枪杆。', appliedDirectly: true } }
    }, false)
    const continuity = tool('continuity_validate', async () => { order.push(`continuity:r${state.revision}`); state = readiness('complete', 'missing', state.revision); return { output: '新版本连续性复核完成。' } })
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); expect(state.qualityCandidateCount ?? 0).toBe(0); order.push('commit'); mocks.committedChapter.mockResolvedValue(true); return { output: '当前版本终态已实际提交。' } }, false)
    mocks.tools = [critic, bridge, edit, continuity, commit]
    queue(response('', [call('explicit-initial-quality', 'quality_analyze', '{"compilationId":"comp"}')]),
      response('', [call('findings', bridge.name, '{"compilationId":"comp"}')]),
      response('', [call('edit', edit.name, '{"chapterId":"c"}')]),
      response('', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'continuity_validate', 'quality_analyze')]), response('正文已保存，检查和终态提交完成。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(order).toEqual(['quality:r3', 'finding', 'edit', 'continuity:r4', 'quality:r4', 'commit'])
    expect(critic.execute).toHaveBeenCalledTimes(2)
    expect(edit.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: 500, reviewAttempts: expect.arrayContaining([oldKey, 'comp:c:4:quality_analyze']) } })
    expect(Number((mocks.runs.get('run')?.usage as { totalTokens: number }).totalTokens)).toBeGreaterThan(723893)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.limitedDelivery).not.toHaveBeenCalled()
  })
  it.each([false, true])('reports known incomplete checks without extra paid calls or a fabricated manuscript delivery; resumed=%s', async resume => {
    let state = readiness('complete', resume ? 'incomplete' : 'missing')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const critic = tool('quality_analyze', async () => {
      state = readiness('complete', 'incomplete')
      return { outcome: 'failed', failureCode: 'QUALITY_REPORT_INCOMPLETE', output: '格式恢复后报告仍不可用，正文保留。' }
    })
    const commit = tool('chapter_bridge_commit', async () => ({ output: '不能提交' }), false)
    const reader = tool('chapter_read', async () => ({ output: '独立核对已完成' }))
    mocks.tools = [critic, commit, reader]
    if (resume) {
      const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
        activeExecutionMs: 100, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
        writeProgress: 1, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [], reviewHandoffCount: 1,
        toolRestrictions: [{ action: 'quality_analyze', target: 'comp', code: 'QUALITY_REPORT_INCOMPLETE', reason: '已确认的报告格式故障' }] }
      mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 2, startedAt: new Date(checkpoint.runStartedAt),
        usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint } })
      queue(response('质量检查仍未完成。'))
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节并说明报告结果', resume: true })
      expect(critic.execute).not.toHaveBeenCalled()
      expect(reader.execute).not.toHaveBeenCalled()
      expect(mocks.chat).toHaveBeenCalledOnce()
      expect(Number((mocks.runs.get('run')?.usage as { totalTokens: number }).totalTokens)).toBeGreaterThanOrEqual(120)
    } else {
      queue(response('', [call('quality', critic.name, '{"compilationId":"comp"}'),
        call('read', reader.name)]), response('质量检查仍未完成。'))
      await run('检查当前章节并说明报告结果')
      expect(critic.execute).toHaveBeenCalledOnce()
      expect(reader.execute).toHaveBeenCalledOnce()
      expect(mocks.chat).toHaveBeenCalledTimes(2)
    }
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(mocks.limitedDelivery).not.toHaveBeenCalled()
    expect(mocks.assertLimitedDelivery).not.toHaveBeenCalled()
    expect(events().at(-1), JSON.stringify(events().slice(-8))).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(events().some(event => event.type === 'run.finished' && event.status === 'succeeded')).toBe(true)
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed' })
    expect(mocks.runs.get('run')?.usage).not.toHaveProperty('deliveryProof')
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
    expect(state.quality).toBe('incomplete')
  })
  it('does not confuse an incomplete report status with a genuinely pending provider request', async () => {
    let state = readiness('complete', 'incomplete')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const critic = tool('quality_analyze', async () => { state = readiness('complete', 'complete'); return { output: '当前版本已取得完整报告。', reviewCompleted: true } })
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); mocks.committedChapter.mockResolvedValue(true); return { output: '完整报告已核对，当前版本已提交。' } }, false)
    mocks.tools = [critic, commit]
    queue(response('', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'quality_analyze')]), response('当前版本已核验并提交。'))
    await run('写下一章')
    expect(critic.execute).toHaveBeenCalledWith(expect.anything(), { compilationId: 'comp' })
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
    expect(events().filter(event => event.type === 'tool.result').map(event => [event.toolName, event.ok])).toEqual([['quality_analyze', true], ['chapter_bridge_commit', true]])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('does not obtain a hidden assessment tool when the original ceiling excludes it', async () => {
    mocks.chat.mockImplementation(async () => response('检查尚未完成，原文保留。'))
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const hidden = tool('quality_analyze', async () => ({ output: '不能越权调用' }))
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '正文已保存，检查仍缺少权限' } }, false)
    mocks.tools = [commit]; mocks.hiddenTools = [hidden]
    queue(response('', [call('commit', commit.name, '{"compilationId":"comp"}')]),
      response('当前任务没有必要检查工具的权限，正文保留，章节尚未提交。'))
    await run('写下一章')
    expect(hidden.execute).not.toHaveBeenCalled()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('stops one explicit critic with an unknown provider outcome without a new request or a commit', async () => {
    mocks.chat.mockImplementation(async () => response('检查尚未完成，原文保留。'))
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => { throw new DataAccessError(502, 'AI_PROVIDER_TIMEOUT', 'unknown outcome') })
    const commit = tool('chapter_bridge_commit', async () => ({ output: '不能提交' }), false)
    mocks.tools = [critic, commit]
    queue(response('', [...withExplicitChecks(call('commit', commit.name, '{"compilationId":"comp"}'), 'quality_analyze')]))
    await run('写下一章')
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(events().some(event => event.type === 'tool.result' && event.callId === 'commit')).toBe(false)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.result')).toEqual([
      expect.objectContaining({ toolName: 'quality_analyze', ok: false, failureCode: 'AI_PROVIDER_TIMEOUT' }),
    ])
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { pendingReviews: [expect.objectContaining({
      compilationId: 'comp', chapterId: 'c', revision: 3, toolName: 'quality_analyze', callId: expect.stringMatching(/^explicit_review_/u),
    })] } })
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'review_receipt_pending' })
    expect(mocks.runs.get('run')?.errorMessage).toBeNull()
  })
  it('terminates supplier quota rejection once with a Chinese actionable notice', async () => {
    mocks.chat.mockRejectedValueOnce(new DataAccessError(502, 'AI_PROVIDER_QUOTA_EXCEEDED', '模型供应商余额或额度不足，请管理员检查上游账户。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章' })
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(events().filter(event => event.type === 'error' && event.message.includes('供应商余额'))).toHaveLength(1)
    expect(events().filter(event => event.type === 'text.final' && event.text.includes('供应商余额'))).toHaveLength(0)
    expect(mocks.runs.get('run')?.errorMessage).toContain('上游账户')
  })
  it('does not pay for a fallback before reporting invalid commit parameters', async () => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => ({ output: '不应执行' }))
    const commit = tool('chapter_bridge_commit', async () => ({ output: '不应执行' }), false)
    commit.parameters = z.object({ compilationId: z.string().min(1) }).strict()
    mocks.tools = [critic, commit]
    queue(response('', [call('invalid-commit', commit.name, '{"compilationId":123}')]), response('参数尚未确认。'))
    await run('检查当前章节的提交参数，不改写正文')
    expect(critic.execute).not.toHaveBeenCalled()
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'invalid-commit', ok: false, summary: '参数校验失败' }))
  })
  it('continues a legacy chat with a broken clock record and preserves the saved usage', async () => {
    const prompt = '说明人物动机与读者能知道的信息。'
    admitCurrentOriginal(prompt)
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 3100, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec: mocks.currentOriginal!.taskSpec, startedAt: new Date(Date.now() + 60_000), currentTurn: 2,
      usage: { promptTokens: 80, completionTokens: 20, totalTokens: 100, checkpoint } })
    queue(response('这一段先交代人物动机。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(mocks.chat, JSON.stringify(events().filter(event => ['error', 'run.finished'].includes(event.type)))).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ promptTokens: 90, completionTokens: 20, totalTokens: 110 })
    expect(mocks.runs.get('run')?.usage?.checkpoint?.activeExecutionMs).toBeGreaterThanOrEqual(3100)
  })
  it.each(['quality_analyze', 'continuity_validate'] as const)('persists %s before dispatch and refuses unknown replay after a fresh resume', async name => {
    mocks.reviewReadiness.mockResolvedValue(readiness(name === 'continuity_validate' ? 'stale' : 'complete', 'missing'))
    const critic = tool(name, async () => {
      const saved = mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews: unknown[] } }
      expect(saved.checkpoint.pendingReviews).toEqual([{ compilationId: 'comp', chapterId: 'c', revision: 3, toolName: name, callId: 'paid-check' }])
      throw new DataAccessError(502, 'AI_PROVIDER_TIMEOUT', 'unknown upstream receipt')
    })
    mocks.tools = [critic]
    queue(response('', [call('paid-check', name, '{"compilationId":"comp"}')]))
    await run('写下一章')
    const stopped = structuredClone(mocks.runs.get('run')!)
    const savedUsage = structuredClone(stopped.usage) as { checkpoint: { activeExecutionMs: number } }
    mocks.chat.mockClear()
    mocks.update.mockResolvedValueOnce(stopped as never)
    // Even a report saved just before the interruption is not the missing
    // original tool receipt; a changed revision cannot erase unknown work.
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'complete', 4))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused', errorMessage: null })
    expect(mocks.runs.get('run')?.outputSummary).toContain('章节检查未完成。正文已保留。')
    const { activeExecutionMs, ...storedCheckpoint } = savedUsage.checkpoint
    expect(mocks.runs.get('run')?.usage).toMatchObject({ ...savedUsage, checkpoint: storedCheckpoint })
    expect((mocks.runs.get('run')?.usage as typeof savedUsage).checkpoint.activeExecutionMs).toBeGreaterThanOrEqual(activeExecutionMs)
  })
  it.each(['QUALITY_REPORT_INCOMPLETE', 'QUALITY_EVIDENCE_UNLOCATED'])('records a known persisted %s report without inventing an unknown paid outcome or refunding the attempt', async failureCode => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => { mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'incomplete')); return { output: '已保存未完成的检查报告', outcome: 'failed', failureCode } })
    mocks.tools = [critic]
    queue(response('', [call('known-report', critic.name, '{"compilationId":"comp"}')]), response('检查尚未完成。'))
    await run('写下一章')
    const usage = mocks.runs.get('run')?.usage as { checkpoint: { reviewAttempts: string[]; pendingReviews?: unknown[] } }
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(usage.checkpoint.pendingReviews).toBeUndefined()
    expect(usage.checkpoint.reviewAttempts).toContain('comp:c:3:quality_analyze')
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', ok: false, failureCode }))
  })
  it.each(['matching', 'wrong-chapter', 'wrong-revision'] as const)('reconciles only a matching finished request receipt: %s', async scenario => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const proof = { version: 1 as const, chapterId: scenario === 'wrong-chapter' ? 'foreign' : 'c',
      revision: scenario === 'wrong-revision' ? 2 : 3, contentHash: 'a'.repeat(64) }
    const critic = tool('quality_analyze', async () => ({ output: '请求返回但报告未保存', outcome: 'failed',
      failureCode: 'QUALITY_REPORT_SAVE_FAILED', reviewRequestFinished: proof }))
    mocks.tools = [critic]
    queue(response('', [call('save-failure', critic.name, '{"compilationId":"comp"}')]), response('检查尚未完成。'))
    await run('检查当前章节并说明报告结果')
    const usage = mocks.runs.get('run')?.usage as { checkpoint: { reviewAttempts: string[]; pendingReviews?: unknown[] } }
    expect(usage.checkpoint.reviewAttempts).toContain('comp:c:3:quality_analyze')
    if (scenario === 'matching') {
      expect(usage.checkpoint.pendingReviews).toBeUndefined()
      expect(critic.execute).toHaveBeenCalledOnce()
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(mocks.fixtureBudgetExhaustions).toBe(0)
      expect(mocks.runs.get('run')?.usage.totalTokens).toBe(20)
      expect(events().some(event => event.type === 'error' && event.code === 'credits_exhausted')).toBe(false)
    } else {
      expect(usage.checkpoint.pendingReviews).toEqual([{ compilationId: 'comp', chapterId: 'c', revision: 3,
        toolName: 'quality_analyze', callId: 'save-failure' }])
      expect(critic.execute).toHaveBeenCalledOnce()
      expect(mocks.chat).toHaveBeenCalledOnce()
      expect(mocks.fixtureBudgetExhaustions).toBe(0)
    }
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', ok: false,
      failureCode: 'QUALITY_REPORT_SAVE_FAILED', reviewRequestFinished: proof }))
    expect(events().at(-1)).not.toMatchObject({ type: 'run.finished', status: 'completed' })
  })
  it('keeps request uncertainty when the returned receipt cannot be durably persisted', async () => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => ({ output: '报告未保存', outcome: 'failed', failureCode: 'QUALITY_REPORT_SAVE_FAILED',
      reviewRequestFinished: { version: 1, chapterId: 'c', revision: 3, contentHash: 'a'.repeat(64) } }))
    mocks.tools = [critic]
    let failed = false
    mocks.journal.mockImplementation(async () => {
      if (!failed && events().some(event => event.type === 'tool.result' && event.callId === 'receipt-not-durable')) {
        failed = true; throw new Error('journal unavailable')
      }
    })
    queue(response('', [call('receipt-not-durable', critic.name, '{"compilationId":"comp"}')]))
    await run('写下一章', undefined, true)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { pendingReviews: [{ callId: 'receipt-not-durable' }] } })
    expect(mocks.chat).toHaveBeenCalledOnce()
  })
  it.each(['persisted', 'unavailable'] as const)('journals a failed billing reconciliation before allowing a new version check: %s', async journal => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => { throw new Error('old local failure') })
    mocks.tools = [critic]
    queue(response('', [call('old-failure', critic.name, '{"compilationId":"comp"}')]), response('检查尚未完成。'))
    await run('写下一章')
    const stopped = structuredClone(mocks.runs.get('run')!)
    mocks.update.mockResolvedValueOnce(stopped as never)
    const receipt = { status: 'terminal_failed_billing_known' as const, sourceRunId: 'run', sourceResultId: 'failed-result',
      sourceReportId: 'failed-report', usageIds: ['primary', 'format'], admissionId: 'author-continue:terminal',
      currentRevision: 4, currentContentHash: 'b'.repeat(64) }
    mocks.settledQuality.mockResolvedValue([{ callId: 'old-failure', compilationId: 'comp', chapterId: 'c', revision: 3,
      toolName: 'quality_analyze', reconciliation: receipt }])
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing', 4))
    mocks.chat.mockReset().mockResolvedValue(response('检查尚未完成，原文保留。'))
    if (journal === 'unavailable') {
      let failed = false
      mocks.journal.mockImplementation(async () => {
        if (!failed && events().some(event => event.type === 'review.reconciled' && event.callId === 'old-failure')) {
          failed = true; throw new Error('reconciliation journal unavailable')
        }
      })
    }
    critic.execute = vi.fn(async () => { mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'incomplete', 4)); return { output: '当前版本仍需复核', outcome: 'failed', failureCode: 'QUALITY_REPORT_INCOMPLETE' } })
    queue(response('', [call('new-version-check', critic.name, '{"compilationId":"comp"}')]), response('检查尚未完成。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'review.reconciled', callId: 'old-failure', revision: 3, receipt }))
    expect(mocks.journal).toHaveBeenCalled()
    if (journal === 'unavailable') {
      expect(critic.execute).not.toHaveBeenCalled()
      expect(mocks.chat).not.toHaveBeenCalled()
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { pendingReviews: [{ callId: 'old-failure', revision: 3 }] } })
      return
    }
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { reviewAttempts: expect.arrayContaining(['comp:c:3:quality_analyze', 'comp:c:4:quality_analyze']) } })
    expect((mocks.runs.get('run')?.usage as { checkpoint: unknown }).checkpoint).not.toHaveProperty('pendingReviews')
  })
  it.each((['cancelled_review_billing_exempt', 'cancelled_review', 'cancelled_review_usage_recorded'] as const).flatMap(status =>
    (['persisted', 'unavailable', 'already-persisted'] as const).map(journal => ({ status, journal }))))('retires $status with $journal audit without resetting the task budget', async ({ status, journal }) => {
    mocks.reviewReadiness.mockResolvedValue(readiness('missing', 'complete'))
    const critic = tool('continuity_validate', async () => { throw new Error('old aborted check') })
    mocks.tools = [critic]
    queue(response('', [call('cancelled-check', critic.name, '{"compilationId":"comp"}')]), response('原检查未确认。'))
    await run('检查当前章节并说明报告结果')
    const stopped = structuredClone(mocks.runs.get('run')!)
    const original = (stopped.usage as { checkpoint: { tokenBudget: number; maxTurns: number; writeProgress: number; readProgress: number } }).checkpoint
    mocks.update.mockResolvedValueOnce(stopped as never)
    const known = status === 'cancelled_review_usage_recorded'
    const receipt = { status, sourceRunId: 'run', sourceResultId: 'cancelled-result',
      sourceReportId: null, sourceStopEventId: 'user-stop', sourceCallId: 'cancelled-check',
      usageOutcome: known ? 'known_preserved' : 'unknown_preserved',
      usageIds: [known ? 'recorded-usage' : 'unknown-exempt-usage'], admissionId: 'author-continue:stop', currentRevision: 3, currentContentHash: 'b'.repeat(64) }
    mocks.cancelledReviews.mockResolvedValue([{ callId: 'cancelled-check', compilationId: 'comp', chapterId: 'c', revision: 3,
      toolName: 'continuity_validate', retirement: receipt, persisted: journal === 'already-persisted' }])
    mocks.chat.mockReset().mockResolvedValue(response('检查尚未完成，正文保留。'))
    mocks.emit.mockClear()
    if (journal === 'unavailable') {
      let failed = false
      mocks.journal.mockImplementation(async () => {
        if (!failed && events().some(event => event.type === 'review.reconciled' && event.callId === 'cancelled-check')) {
          failed = true; throw new Error('retirement journal unavailable')
        }
      })
    }
    critic.execute = vi.fn(async () => {
      // Retirement unlocks execution; it does not certify an assessment or grant progress/budget.
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: original.tokenBudget,
        maxTurns: original.maxTurns, writeProgress: original.writeProgress, readProgress: original.readProgress } })
      mocks.reviewReadiness.mockResolvedValue(readiness('incomplete', 'complete'))
      return { output: '本次真实检查仍需复核', outcome: 'failed', failureCode: 'CONTINUITY_REPORT_INCOMPLETE' }
    })
    queue(response('', [call('fresh-check', critic.name, '{"compilationId":"comp"}')]), response('检查尚未完成。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节并说明报告结果', resume: true })
    const audits = events().filter(event => event.type === 'review.reconciled')
    expect(audits).toEqual(journal === 'already-persisted' ? [] : [expect.objectContaining({ callId: 'cancelled-check', receipt })])
    if (journal === 'unavailable') {
      expect(critic.execute).not.toHaveBeenCalled()
      expect(mocks.chat).not.toHaveBeenCalled()
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { pendingReviews: [{ callId: 'cancelled-check' }], tokenBudget: original.tokenBudget } })
    } else {
      expect(critic.execute).toHaveBeenCalledOnce()
      expect(events().filter(event => event.type === 'tool.call' && event.toolName === 'continuity_validate')).toEqual([expect.objectContaining({ callId: 'fresh-check', args: { compilationId: 'comp' } })])
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
      expect((mocks.runs.get('run')?.usage as { checkpoint: unknown }).checkpoint).not.toHaveProperty('pendingReviews')
      expect((mocks.runs.get('run')?.usage as { checkpoint: { reviewAttempts: string[] } }).checkpoint.reviewAttempts)
        .not.toContain('review-retired:author-continue:stop:cancelled-check')
    }
  })
  it.each(['direct', 'after-read', 'quality-read', 'old-pauses'] as const)('commits explicit current opinion decisions %s without replacing them or repeating a critic on resume', async path => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const retained = [{ source: 'quality' as const, reportId: 'report', findingId: 'actual-finding', reason: '保留人物紧张时的短句节奏，改写会损害当前场景。' }]
    const feedback = { key: 'b'.repeat(64), taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c',
      orderIndex: 1, compilationId: 'comp', revision: 23, contentHash: 'a'.repeat(64) }
    let state = { ...readiness('complete', 'complete', 23), qualityCandidateCount: 1, decisionPending: true,
      requiredDecisions: retained, retainedDecisions: [], decisionFeedback: feedback,
      decisionDetails: [{ ...retained[0], evidence: '他停住脚步。', explanation: '此处短句保留人物犹豫。', suggestion: '核对节奏。', severity: 'advisory', disposition: 'pending' }] }
    mocks.reviewReadiness.mockImplementation(async () => state)
    const reader = tool('chapter_bridge_get', async () => ({ output: `检查已完成；待处理引用 ${JSON.stringify(retained)}`, reviewDecisionFeedback: feedback }))
    const qualityReader = tool('quality_report_get', async () => ({ output: '真实原文和意见已读取', reviewDecisionFeedback: feedback }))
    const critic = tool('quality_analyze', async () => ({ output: '不应重复请求' }))
    const continuity = tool('continuity_validate', async () => ({ output: '不应重复请求' }))
    const commit = { ...tool('chapter_bridge_commit', async () => {
      state = { ...state, decisionPending: false }
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '留置原因已记录，章节终态已提交', requiredResult: { targetId: 'c', contentHash: 'a'.repeat(64) } }
    }, false), parameters: z.object({ compilationId: z.string(), retainedFindings: z.array(z.object({
      source: z.literal('quality'), reportId: z.string(), findingId: z.string(), reason: z.string(),
    })).optional() }) }
    mocks.tools = [reader, qualityReader, critic, continuity, commit]
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: path === 'old-pauses' ? 6 : 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 20, writeBaseline: 0, readProgress: 7, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 59, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 678608, completionTokens: 0, totalTokens: 678608, checkpoint } })
    const explicitCommit = call('retain-commit', commit.name, JSON.stringify({ compilationId: 'comp', retainedFindings: retained }))
    mocks.chat.mockImplementationOnce(async input => {
      expect(input.messages.some(message => typeof message.content === 'string' && message.content.includes('当前真实意见')
        && message.content.includes('actual-finding'))).toBe(true)
      expect(input.messages.some(message => typeof message.content === 'string' && message.content.includes('此处短句保留人物犹豫'))).toBe(true)
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { stagnantBatches: checkpoint.stagnantBatches, tokenBudget: 500, maxTurns: 1 } })
      return response('', [path === 'direct' ? explicitCommit : path === 'after-read' ? call('read-current-decisions', reader.name, '{"compilationId":"comp"}')
        : call('inspect-report', qualityReader.name, '{"reportId":"report"}')])
    })
    if (path !== 'direct') mocks.chat.mockImplementationOnce(async () => {
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { stagnantBatches: checkpoint.stagnantBatches + 1,
        tokenBudget: 500, maxTurns: 1, readProgress: 7, writeProgress: 20, consumedReviewDecisionFeedback: [feedback.key] } })
      return response('', [explicitCommit])
    })
    queue(response('已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(reader.execute).toHaveBeenCalledTimes(path === 'after-read' ? 1 : 0)
    expect(qualityReader.execute).toHaveBeenCalledTimes(['quality-read', 'old-pauses'].includes(path) ? 1 : 0)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledWith(expect.anything(), { compilationId: 'comp', retainedFindings: retained })
    expect(critic.execute).not.toHaveBeenCalled()
    expect(continuity.execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: 500, maxTurns: 1, writeProgress: 21, resumeCount: 0 } })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['repeat', 'other-tool', 'resume', 'failed-read', 'stale-feedback', 'persist-failure'] as const)('does not replenish decision feedback or invent progress: %s', async scenario => {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
    mocks.currentOriginal = { prompt: '写下一章', taskSpec }
    const feedback = { key: 'b'.repeat(64), taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c',
      orderIndex: 1, compilationId: 'comp', revision: 23, contentHash: 'a'.repeat(64) }
    let state = { ...readiness('complete', 'complete', 23), qualityCandidateCount: 1, decisionPending: true, decisionFeedback: feedback }
    mocks.reviewReadiness.mockImplementation(async () => state)
    const reader = tool('quality_report_get', async () => {
      if (scenario === 'stale-feedback') state = { ...state, decisionFeedback: { ...feedback, contentHash: 'c'.repeat(64), key: 'c'.repeat(64) } }
      if (scenario === 'persist-failure') {
        const update = mocks.update.getMockImplementation()!
        let failed = false
        mocks.update.mockImplementation(async input => {
          const checkpoint = (input.data.usage as { checkpoint?: { stagnantBatches?: number; consumedReviewDecisionFeedback?: string[] } } | undefined)?.checkpoint
          if (!failed && checkpoint?.stagnantBatches === 5 && checkpoint.consumedReviewDecisionFeedback?.includes(feedback.key)) {
            failed = true; throw new Error('feedback checkpoint transaction unavailable')
          }
          return update(input)
        })
      }
      return { output: '当前报告与具体意见', reviewDecisionFeedback: feedback,
        ...(scenario === 'failed-read' ? { outcome: 'failed' as const, failureCode: 'REPORT_READ_FAILED' } : {}) }
    })
    const bridgeReader = tool('chapter_bridge_get', async () => ({ output: '同一意见，不产生新的决定', reviewDecisionFeedback: feedback }))
    const commit = tool('chapter_bridge_commit', async () => ({ output: '不应提交' }), false)
    const critic = tool('quality_analyze', async () => ({ output: '不应再次检查' }))
    mocks.tools = [reader, bridgeReader, commit, critic]
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 20, writeBaseline: 0, readProgress: 7, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 59, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 678608, completionTokens: 0, totalTokens: 678608, checkpoint } })
    queue(response('', [call('first-read', reader.name, '{"reportId":"report"}')]))
    const successful = ['repeat', 'other-tool', 'resume'].includes(scenario)
    if (successful) queue(response('', [call('again', scenario === 'other-tool' ? bridgeReader.name : reader.name,
      scenario === 'other-tool' ? '{"compilationId":"comp"}' : '{"reportId":"report"}')]))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(mocks.chat).toHaveBeenCalledTimes(scenario === 'persist-failure' ? 1 : successful ? 3 : 2)
    expect(mocks.fixtureBudgetExhaustions).toBe(scenario === 'persist-failure' ? 0 : 1)
    if (scenario !== 'persist-failure') {
      expect(mocks.runs.get('run')?.usage.totalTokens).toBe(678608 + (successful ? 20 : 10))
      expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    }
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(critic.execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: 500, maxTurns: 1,
      writeProgress: 20, readProgress: 7, stagnantBatches: successful ? 6 : 5 } })
    expect(events().at(-1)).not.toMatchObject({ type: 'run.finished', status: 'succeeded' })
    if (scenario === 'resume') {
      const stopped = structuredClone(mocks.runs.get('run')!)
      mocks.update.mockResolvedValueOnce({ ...stopped, startedAt: new Date(checkpoint.runStartedAt) } as never)
      mocks.chat.mockClear()
      // Continue does not replenish the actual exhausted synthetic wallet.
      mocks.chat.mockImplementation(async () => fixtureBudgetExhausted())
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
      expect(mocks.chat).toHaveBeenCalledOnce()
      expect(mocks.fixtureBudgetExhaustions).toBe(2)
      expect(mocks.runs.get('run')?.usage.totalTokens).toBe(678628)
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { consumedReviewDecisionFeedback: [feedback.key],
        stagnantBatches: 6, writeProgress: 20, readProgress: 7, tokenBudget: 500 } })
    }
  })
  it('inherits unresolved review evidence on a typed continuation without a fresh budget or paid turn', async () => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => { throw new DataAccessError(502, 'AI_PROVIDER_TRANSPORT', 'unknown') })
    mocks.tools = [critic]
    queue(response('', [call('unknown-check', critic.name, '{"compilationId":"comp"}')]), response('原调用结果未知，等待确认。'))
    await run('写下一章')
    const original = { ...structuredClone(mocks.runs.get('run')!), id: 'prior' }
    mocks.previous.mockResolvedValue(original as never)
    mocks.priorRuns.mockResolvedValue([original])
    mocks.original.mockResolvedValue({ parts: [{ type: 'text', text: '写下一章' }] })
    mocks.chat.mockClear()
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续' })
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused', errorMessage: null })
    expect(mocks.runs.get('run')?.outputSummary).toContain('章节检查未完成。正文已保留。')
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { inheritedTokens: (original.usage as { totalTokens: number }).totalTokens, inheritedTurns: original.currentTurn,
      pendingReviews: [{ compilationId: 'comp', chapterId: 'c', revision: 3, toolName: 'quality_analyze', callId: 'unknown-check' }] } })
  })
  it('protects standalone quality requests without creating a compiler on resume', async () => {
    const critic = tool('quality_analyze', async () => { throw new DataAccessError(502, 'AI_PROVIDER_TIMEOUT', 'unknown') })
    mocks.tools = [critic]
    queue(response('', [call('standalone', critic.name, '{"chapterId":"c"}')]))
    await run('检查当前章节')
    const stopped = structuredClone(mocks.runs.get('run')!)
    expect(stopped.usage).toMatchObject({ checkpoint: { pendingReviews: [ { compilationId: null, chapterId: 'c', revision: 1,
      toolName: 'quality_analyze', callId: 'standalone' } ] } })
    mocks.update.mockResolvedValueOnce(stopped as never)
    mocks.chat.mockClear()
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节', resume: true })
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused', errorMessage: null })
    expect(mocks.runs.get('run')?.outputSummary).toContain('章节检查未完成。正文已保留。')
  })
  it('sends no critic when pre-dispatch evidence cannot persist and does not invent an unknown request', async () => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => ({ output: '不应执行' }))
    mocks.tools = [critic]
    mocks.update.mockImplementation(async input => {
      if ((input.data.usage as { checkpoint?: { pendingReviews?: unknown[] } } | undefined)?.checkpoint?.pendingReviews?.length) throw new Error('checkpoint unavailable')
      return {} as never
    })
    queue(response('', [call('not-sent', critic.name, '{"compilationId":"comp"}')]))
    await run('写下一章', undefined, true)
    expect(critic.execute).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect((mocks.runs.get('run')?.usage as { checkpoint: unknown }).checkpoint).not.toHaveProperty('pendingReviews')
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })
  it.each(['default', 'alias', 'envelope'] as const)('journals normalized %s critic targets without an editor chapter and survives resume', async format => {
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => {
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { pendingReviews: [{ compilationId: 'comp', chapterId: 'c',
        revision: 3, toolName: 'quality_analyze', callId: 'normalized' }] } })
      throw new DataAccessError(502, 'AI_PROVIDER_TIMEOUT', 'unknown')
    })
    critic.parameters = z.object({ compilationId: z.string().optional() })
    critic.coerceArgs = raw => {
      const args = raw as { compilationId?: string; compilation_id?: string }
      return { compilationId: args.compilationId ?? args.compilation_id }
    }
    mocks.tools = [critic]
    const args = format === 'default' ? '{}' : format === 'alias' ? '{"compilation_id":"comp"}' : '{"arguments":"{\\"compilationId\\":\\"comp\\"}"}'
    queue(response('', [call('normalized', critic.name, args)]))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, mode: 'build', prompt: '写下一章' })
    const stopped = structuredClone(mocks.runs.get('run')!)
    mocks.update.mockResolvedValueOnce(stopped as never)
    mocks.chat.mockClear()
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, mode: 'build', prompt: '写下一章', resume: true })
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused', errorMessage: null })
    expect(mocks.runs.get('run')?.outputSummary).toContain('章节检查未完成。正文已保留。')
  })
})

describe('historical supplemental metadata with the current tool approval contract', () => {
  it.each(['approve', 'paused-accepted', 'reject', 'expired', 'unknown', 'wrong-target'] as const)(
    '%s preserves history and counters while only the actual current call can receive approval and dispatch', async scenario => {
      const prompt = '检查当前章节', taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
      mocks.currentOriginal = { prompt, taskSpec }; mocks.chapters[0].revision = 4
      let state = readiness('incomplete', 'complete', 4)
      mocks.reviewReadiness.mockImplementation(async () => state)
      const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
        activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
        writeProgress: 3, writeBaseline: 0, readProgress: 11, readBaseline: 0, progressSignatures: [], reviewAttempts: ['original-consumed'], consumedReviewDecisionFeedback: ['e'.repeat(64)] }
      mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 27, startedAt: new Date(checkpoint.runStartedAt),
        usage: { promptTokens: 30, completionTokens: 10, totalTokens: 40, checkpoint } })
      const historical = { id: 'old-supplement-result', runId: 'run', seq: 2, type: 'tool.result', createdAt: new Date(0),
        payload: { type: 'tool.result', runId: 'run', seq: 2, ts: new Date(0).toISOString(), messageId: 'old', callId: 'old-supplement', toolName: 'ask_user',
          ok: scenario === 'paused-accepted', summary: 'Historical supplemental answer', durationMs: 1 } as AgentStreamEvent }
      mocks.runEvents.push(structuredClone(historical))
      const before = structuredClone(mocks.chapters), dispatches: string[] = []
      const ask = tool('ask_user', async () => { throw new Error('Old supplemental questions are not a current phase gate') })
      const critic = tool('continuity_validate', async (ctx, raw) => {
        if ((raw as { compilationId: string }).compilationId !== 'comp') throw new DataAccessError(403, 'AUTHOR_CHAPTER_SCOPE', '其他编译不属于当前作者目标，未派发。')
        dispatches.push(ctx!.callId)
        Object.assign(beginTextRequest('actual-current-usage').record, { status: scenario === 'unknown' ? 'unknown' : 'terminal', billingKnown: scenario !== 'unknown' })
        if (scenario === 'unknown') throw new DataAccessError(502, 'AI_PROVIDER_TRANSPORT', 'Actual current request is unresolved')
        state = readiness('complete', 'complete', 4)
        return { output: '实际当前版本报告已保存；剧情意见保持真实。', reviewCompleted: true }
      })
      critic.permission.build = 'ask'; critic.alwaysConfirm = true
      mocks.approval.mockResolvedValue({ approved: !['reject', 'expired'].includes(scenario), alwaysAllow: false, timedOut: scenario === 'expired' })
      mocks.tools = [ask, critic]
      queue(response('', [call('current-check', critic.name, JSON.stringify({ compilationId: scenario === 'wrong-target' ? 'other' : 'comp' }))]), response('按实际报告说明完成情况，原文保留。'))
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
      expect(ask.execute).not.toHaveBeenCalled()
      expect(mocks.approval).toHaveBeenCalledOnce()
      expect(dispatches).toEqual(['approve', 'paused-accepted', 'unknown'].includes(scenario) ? ['current-check'] : [])
      expect(mocks.chapters).toEqual(before)
      expect(mocks.runEvents.find(event => event.id === historical.id)).toEqual(historical)
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: 500, maxTurns: 1, writeProgress: 3, readProgress: 11,
        reviewAttempts: expect.arrayContaining(['original-consumed']), consumedReviewDecisionFeedback: checkpoint.consumedReviewDecisionFeedback } })
      if (scenario === 'unknown') {
        expect(mocks.chat).toHaveBeenCalledOnce()
        expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toEqual([{ compilationId: 'comp', chapterId: 'c', revision: 4, toolName: 'continuity_validate', callId: 'current-check' }])
        expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
      } else {
        expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
        expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'current-check', ok: ['approve', 'paused-accepted'].includes(scenario) }))
      }
    })
})

describe('author Continue bootstraps checks through the real execution loop', () => {
  function restored() {
    const prompt = '修改本章', taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 1, chapterId: 'c' }], titleAndBodyOnly: false, repairAuthorized: true }
    mocks.currentOriginal = { prompt, taskSpec }; mocks.chapters[0].revision = 4
    const item: import('../../api/lib/agent/continued-review-recovery.js').ContinuedReviewRecovery = {
      callId: 'old-unknown', toolName: 'quality_analyze', compilationId: 'comp', chapterId: 'c', revision: 4, persisted: false,
      receipt: { status: 'author_continued_review', usageOutcome: 'unknown_preserved', sourceRunId: 'run', sourceCallId: 'old-unknown',
        sourceResultId: 'old-result', sourceReportId: null, usageIds: ['old-held-usage'], admissionId: 'author-continue:pause', admissionEventId: 'author-start',
        taskId: taskSpec.id, currentRevision: 4, currentContentHash: 'b'.repeat(64), currentContextHash: 'c'.repeat(64), recoveryKey: 'author-continued-review:' + 'd'.repeat(64) },
    }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 9, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      readProgress: 3, readBaseline: 0, writeProgress: 3, writeBaseline: 0, progressSignatures: [], reviewAttempts: ['old-consumed-attempt'],
      pendingReviews: [{ compilationId: item.compilationId, chapterId: item.chapterId, revision: item.revision, toolName: item.toolName, callId: item.callId }],
      inputProtocolRecovery: { protocol: 2, key: 'a'.repeat(64) } }
    const usage = { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 24, startedAt: new Date(checkpoint.runStartedAt), usage })
    mocks.continuedReviews.mockImplementation(async () => [{ ...item, persisted: events().some(event => event.type === 'review.reconciled' && event.callId === item.callId) }])
    const evidence = (phases: Array<'continuity' | 'quality'>) => ({ taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c',
      orderIndex: 1, contentHash: persistedContentHash(mocks.chapters[0].content), phases })
    const execute = () => executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build',
      prompt: '继续', resume: true, authorContinue: { eventId: 'pause', afterSeq: 3 }, modelTier: 'speed' })
    const settleKnown = () => mocks.settledQuality.mockResolvedValue([{ callId: item.callId, toolName: item.toolName, compilationId: item.compilationId, chapterId: item.chapterId, revision: item.revision,
      reconciliation: { status: 'terminal_failed_billing_known', sourceRunId: 'run', sourceResultId: 'old-result', sourceReportId: null, usageIds: ['old-held-usage'],
        admissionId: 'author-continue:pause', currentRevision: 4, currentContentHash: persistedContentHash(mocks.chapters[0].content) } }])
    return { item, taskSpec, checkpoint, usage, evidence, execute, settleKnown }
  }
  it('reconciles actual known billing then lets native observations complete both current reports and commit', async () => {
    const f = restored(), order: string[] = []
    const accounting = { status: 'terminal_failed_billing_known' as const, sourceRunId: 'run', sourceResultId: 'old-result', sourceReportId: null,
      usageIds: ['old-held-usage'], admissionId: 'author-continue:pause', currentRevision: 4, currentContentHash: persistedContentHash(mocks.chapters[0].content) }
    mocks.settledQuality.mockResolvedValue([{ callId: f.item.callId, toolName: f.item.toolName, compilationId: f.item.compilationId,
      chapterId: f.item.chapterId, revision: f.item.revision, reconciliation: accounting }])
    let state = readiness('missing', 'missing', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const continuity = tool('continuity_validate', async () => ({ output: 'saved current continuity' }))
    continuity.execute = vi.fn(async ctx => {
      order.push('continuity'); expect(mocks.chat).toHaveBeenCalledOnce()
      expect(ctx.modelRuntime).toMatchObject({ tier: 'speed', modelName: 'selected-current-model', provider: 'selected-provider', multiplierBps: 12000 })
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1060, checkpoint: { stagnantBatches: 9, tokenBudget: 500,
        pendingReviews: [expect.objectContaining({ callId: 'native-continuity', toolName: continuity.name })],
        reviewAttempts: expect.arrayContaining(['old-consumed-attempt', 'comp:c:4:continuity_validate:protocol8']) } })
      expect(mocks.journal).toHaveBeenCalled()
      state = { ...readiness('complete', 'missing', 4), progressEvidence: f.evidence(['continuity']) }
      return { output: 'saved current continuity' }
    })
    const quality = tool('quality_analyze', async () => {
      order.push('quality'); expect(mocks.chat).toHaveBeenCalledTimes(2)
      state = { ...readiness('complete', 'complete', 4), progressEvidence: f.evidence(['continuity', 'quality']) }
      return { output: 'saved current quality' }
    })
    const commit = tool('chapter_bridge_commit', async () => { expect(state.ready).toBe(true); order.push('commit'); mocks.committedChapter.mockResolvedValue(true);
      return { output: '已核对本章当前版本并实际提交。', requiredResult: { targetId: 'c', contentHash: persistedContentHash(mocks.chapters[0].content) } } }, false)
    mocks.tools = [continuity, quality, commit]
    mocks.chat.mockImplementation(async request => {
      order.push('main')
      if (state.continuity !== 'complete') return response('', [call('native-continuity', continuity.name, '{"compilationId":"comp"}')])
      if (state.quality !== 'complete') {
        expect(request.messages.some(message => message.role === 'tool' && message.content?.includes('saved current continuity'))).toBe(true)
        return response('', [call('native-quality', quality.name, '{"compilationId":"comp"}')])
      }
      if (!await mocks.committedChapter()) return response('', [call('native-commit', commit.name, '{"compilationId":"comp"}')])
      return response('已核对实际当前报告并提交。')
    })
    await f.execute()
    expectStatusNotices()
    expect(order).toEqual(['main', 'continuity', 'main', 'quality', 'main', 'commit', 'main'])
    expect(continuity.execute).toHaveBeenCalledOnce(); expect(quality.execute).toHaveBeenCalledOnce(); expect(mocks.chat).toHaveBeenCalledTimes(4)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'review.reconciled', callId: 'old-unknown', receipt: accounting }))
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1090, checkpoint: { stagnantBatches: 0, tokenBudget: 500, maxTurns: 1,
      readProgress: 3, writeProgress: 4, reviewAttempts: expect.arrayContaining(['old-consumed-attempt', 'comp:c:4:quality_analyze']) } })
    expectStatusNotices()
  })
  it('retires only the authenticated old quality execution lock and preserves its unknown usage while native work continues', async () => {
    const f = restored(), oldReceipt = structuredClone(f.item.receipt)
    mocks.reviewReadiness.mockResolvedValue({ ...readiness('complete', 'complete', 4), progressEvidence: f.evidence(['continuity', 'quality']) })
    const quality = tool('quality_analyze', async () => ({ output: 'must not send' })), continuity = tool('continuity_validate', async () => ({ output: 'must not send' }))
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '实际当前正文已提交。' } }, false)
    mocks.tools = [quality, continuity, commit]
    queue(response('', [call('native-commit-after-continue', commit.name, '{"compilationId":"comp"}')]), response('实际当前报告与正文已提交。'))
    await f.execute()
    expect(quality.execute).not.toHaveBeenCalled(); expect(continuity.execute).not.toHaveBeenCalled()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(f.item.receipt).toEqual(oldReceipt)
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
    expect(mocks.runs.get('run')?.usage.checkpoint.reviewAttempts).toEqual(f.checkpoint.reviewAttempts)
    expect(events().filter(event => event.type === 'review.reconciled')).toEqual([expect.objectContaining({ callId: f.item.callId,
      receipt: oldReceipt })])
    expect(mocks.continuedDispatch).not.toHaveBeenCalled()
  })
  it('keeps the old pending lock when its author-Continue retirement receipt cannot be durably journaled', async () => {
    const f = restored()
    mocks.journal.mockImplementation(async () => {
      if (events().some(event => event.type === 'review.reconciled' && event.callId === f.item.callId)) throw new Error('retirement journal unavailable')
    })
    const quality = tool('quality_analyze', async () => ({ output: 'must not dispatch' }))
    mocks.tools = [quality]
    await f.execute()
    expect(quality.execute).not.toHaveBeenCalled(); expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toEqual(f.checkpoint.pendingReviews)
    expect(mocks.runs.get('run')?.usage.checkpoint.reviewAttempts).toEqual(f.checkpoint.reviewAttempts)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(f.usage.totalTokens)
  })
  it.each(['matching', 'uncommitted', 'other-compilation', 'other-chapter', 'other-revision'] as const)(
    'keeps unknown accounting separate from current committed-report evidence: %s', async scenario => {
      const f = restored()
      mocks.continuedReviews.mockResolvedValue([])
      mocks.reviewReadiness.mockResolvedValue({ ...readiness('complete', 'complete', scenario === 'other-revision' ? 5 : 4),
        compilationId: scenario === 'other-compilation' ? 'other' : 'comp', chapterId: scenario === 'other-chapter' ? 'other' : 'c',
        terminalCommitted: scenario !== 'uncommitted', progressEvidence: f.evidence(['continuity', 'quality']) })
      const quality = tool('quality_analyze', async () => ({ output: 'must not send' })), continuity = tool('continuity_validate', async () => ({ output: 'must not send' }))
      mocks.tools = [quality, continuity]; queue(response('已核对真实提交回执。'))
      await f.execute()
      expect(quality.execute).not.toHaveBeenCalled(); expect(continuity.execute).not.toHaveBeenCalled()
      expect(mocks.chat).not.toHaveBeenCalled()
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1050, checkpoint: { pendingReviews: f.checkpoint.pendingReviews,
        reviewAttempts: f.checkpoint.reviewAttempts, tokenBudget: 500, stagnantBatches: 9 } })
      expect(mocks.runs.get('run')).toMatchObject({ status: 'paused' })
      expect(events().filter(event => event.type === 'review.reconciled')).toEqual([])
      expect(await mocks.reviewReadiness()).toMatchObject({ terminalCommitted: scenario !== 'uncommitted',
        chapterId: scenario === 'other-chapter' ? 'other' : 'c', compilationId: scenario === 'other-compilation' ? 'other' : 'comp', revision: scenario === 'other-revision' ? 5 : 4 })
    })
  it.each(['body', 'context', 'admission', 'cancel'] as const)('keeps source drift and real authority separate from an ended report; %s drift cannot certify a second synthetic phase', async kind => {
    const f = restored(); f.settleKnown()
    let state = readiness('missing', 'missing', 4), drifted = false
    mocks.reviewReadiness.mockImplementation(async () => state)
    const continuity = tool('continuity_validate', async () => {
      if (!drifted) {
        drifted = true
        state = readiness('complete', 'missing', 4)
        if (kind === 'body') { mocks.chapters[0].revision = 5; mocks.chapters[0].content = '作者随后保存的当前正文'; state = readiness('stale', 'missing', 5) }
        if (kind === 'context') { mocks.chapters[1].content = '作者更新的前文证据'; state = readiness('stale', 'missing', 4) }
        if (kind === 'admission') quality.permission.build = 'deny'
        if (kind === 'cancel') expect((await import('../../api/lib/agent/active-runs.js')).stopAgentRun('run')).toBe(true)
        return { output: kind === 'body' || kind === 'context' ? '原请求已结束；来源已变化，必须检查当前来源。' : '本次连续性报告已完成。', reviewCompleted: true }
      }
      state = readiness('complete', state.quality, state.revision)
      return { output: `当前来源连续性报告已保存；revision=${state.revision}`, reviewCompleted: true }
    })
    const quality = tool('quality_analyze', async () => {
      expect(state.continuity).toBe('complete')
      expect(state.revision).toBe(kind === 'body' ? 5 : 4)
      state = readiness('complete', 'complete', state.revision)
      return { output: `当前正文质量报告已保存；revision=${state.revision}`, reviewCompleted: true }
    })
    const commit = tool('chapter_bridge_commit', async () => {
      expect(state.ready).toBe(true); expect(state.quality).toBe('complete'); expect(state.continuity).toBe('complete')
      mocks.committedChapter.mockResolvedValue(true)
      state = { ...state, terminalCommitted: true }
      return { output: `当前版本已实际提交；revision=${state.revision}` }
    }, false)
    mocks.tools = [continuity, quality, commit]
    mocks.chat.mockImplementation(async request => {
      const observed = request.messages.filter(message => message.role === 'tool')
      if (!observed.some(message => message.toolCallId === 'current-continuity')) return response('', [call('current-continuity', continuity.name, '{"compilationId":"comp"}')])
      if (observed.some(message => message.content?.includes('必须检查当前来源')) && !observed.some(message => message.toolCallId === 'recheck-current-source'))
        return response('', [call('recheck-current-source', continuity.name, '{"compilationId":"comp"}')])
      if (!observed.some(message => message.toolCallId === 'current-quality')) return response('', [call('current-quality', quality.name, '{"compilationId":"comp"}')])
      if (kind === 'admission') return response('当前质量检查未获授权，正文和已有报告保留，章节未提交。')
      if (!observed.some(message => message.toolCallId === 'commit-current')) return response('', [call('commit-current', commit.name, '{"compilationId":"comp"}')])
      return response('实际当前正文与两项报告已核对并提交。')
    })
    await f.execute()
    const complete = kind === 'body' || kind === 'context'
    expect(vi.mocked(continuity.execute).mock.calls.map(([ctx]) => ctx.callId)).toEqual(complete ? ['current-continuity', 'recheck-current-source'] : ['current-continuity'])
    expect(quality.execute).toHaveBeenCalledTimes(complete ? 1 : 0)
    expect(commitEffect(commit)).toHaveBeenCalledTimes(complete ? 1 : 0)
    expect(await mocks.committedChapter()).toBe(complete)
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    if (complete) {
      expect(events().filter(event => event.type === 'tool.result' && event.ok).map(event => event.toolName))
        .toEqual(['continuity_validate', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit'])
      expect(state).toMatchObject({ ready: true, revision: kind === 'body' ? 5 : 4, terminalCommitted: true })
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } else if (kind === 'cancel') expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
    else {
      expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'current-quality', ok: false }))
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    }
    expect(mocks.continuedDispatch).not.toHaveBeenCalled(); expect(mocks.continuedRepair).not.toHaveBeenCalled()
    expect(events().filter(event => event.type === 'tool.call').every(event => event.type === 'tool.call' && !event.callId.startsWith('continued_review_'))).toBe(true)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: 500, maxTurns: 1, reviewAttempts: expect.arrayContaining(['old-consumed-attempt']) } })
  })
  it('rechecks actual chapter ownership after an approval wait and sends no provider request after ownership is lost', async () => {
    const f = restored(); f.settleKnown()
    let providerDispatched = false
    const quality = tool('quality_analyze', async ctx => {
      if (mocks.chapters[0].authorId !== ctx!.userId) throw new DataAccessError(403, 'AUTHOR_CHAPTER_SCOPE', '审批期间章节归属已变化，未派发。')
      providerDispatched = true; return { output: '不可到达' }
    })
    quality.permission.build = 'ask'; quality.alwaysConfirm = true
    mocks.tools = [quality]; mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing', 4))
    mocks.approval.mockImplementationOnce(async () => {
      mocks.chapters[0].authorId = 'another-author'
      mocks.reviewReadiness.mockResolvedValue(null)
      return { approved: true, alwaysAllow: false, timedOut: false }
    })
    queue(response('', [call('approved-current-quality', quality.name, '{"compilationId":"comp"}')]), response('章节归属已变化，本次未执行检查。'))
    await f.execute()
    expect(mocks.approval).toHaveBeenCalledOnce(); expect(mocks.continuedDispatch).not.toHaveBeenCalled()
    expect(quality.execute).toHaveBeenCalledOnce(); expect(providerDispatched).toBe(false)
    expect(mocks.chapters[0].content).toBe('当前章节正文')
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'approved-current-quality', ok: false, failureCode: 'AUTHOR_CHAPTER_SCOPE' }))
  })
  it('hands this exact verified quality repair r4→r5 to the ordinary main loop once, without another Continue or old synthetic key', async () => {
    const f = restored(); f.settleKnown()
    const before = mocks.chapters[0].content, after = '该检查实际原子修订后的正文'
    let state = readiness('complete', 'missing', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const quality = tool('quality_analyze', async () => {
      mocks.chapters[0].content = after; mocks.chapters[0].revision = 5
      mocks.continuedReviews.mockResolvedValue([])
      state = readiness('stale', 'stale', 5)
      return { output: '本调用真实保存报告并原子修补，新版仍须原流程复核', reviewCompleted: false, reviewOutcome: 'evidence_repair_required',
        semanticTransition: { targetId: 'chapter:c', beforeHash: persistedContentHash(before), afterHash: persistedContentHash(after) },
        snapshot: { target: 'chapter', targetId: 'c', field: 'content', previousValue: before },
        display: { kind: 'qualityReport', reportId: 'actual-report', chapterId: 'c', chapterRevision: 5, status: 'repaired', repairRound: 1, findings: [], appliedBodyChange: { version: 1, chapterId: 'c', chapterTitle: '章', before, after, sourceRevision: 4, targetRevision: 5 } } }
    })
    mocks.continuedRepair.mockResolvedValue({ chapterId: 'c', beforeHash: persistedContentHash(before), afterHash: persistedContentHash(after) })
    const continuation = tool('chapter_read', async () => { throw new DataAccessError(502, 'AI_PROVIDER_QUOTA_EXCEEDED', 'test ends normal continuation') })
    mocks.tools = [quality, continuation]
    queue(response('', [call('native-quality', quality.name, '{"compilationId":"comp"}')]), response('', [call('native-current-read', continuation.name, '{"chapterId":"c"}')]), response('已保存实际修订，新版检查仍未完成。'))
    await f.execute()
    expect(quality.execute).toHaveBeenCalledOnce(); expect(mocks.chat).toHaveBeenCalledTimes(3); expect(continuation.execute).toHaveBeenCalledOnce()
    expect(mocks.continuedRepair).not.toHaveBeenCalled()
    expect(mocks.chapters[0]).toMatchObject({ content: after, revision: 5 })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1080, checkpoint: { writeProgress: 4, tokenBudget: 500,
      reviewAttempts: expect.arrayContaining(['old-consumed-attempt', 'comp:c:4:quality_analyze']) } })
    expect(events().filter(event => event.type === 'error' && event.code === 'CONTINUED_REVIEW_INPUT_STALE')).toEqual([])
  })
  it('fences a new post-admission unknown request across worker restart without borrowing the old Continue receipt', async () => {
    const f = restored()
    let unknown: ReturnType<typeof beginTextRequest>['record'] | undefined
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing', 4))
    const quality = tool('quality_analyze', async () => {
      unknown = beginTextRequest('new-held-usage').record
      unknown.status = 'unknown'; unknown.billingKnown = false
      throw new DataAccessError(502, 'AI_PROVIDER_TRANSPORT', 'unknown actual request')
    })
    mocks.tools = [quality]
    queue(response('', [call('new-quality-after-admission', quality.name, '{"compilationId":"comp"}')]))
    await f.execute()
    const stopped = structuredClone(mocks.runs.get('run')!)
    expect(quality.execute).toHaveBeenCalledOnce(); expect(mocks.chat).toHaveBeenCalledOnce()
    expect(stopped.usage).toMatchObject({ totalTokens: 1060, checkpoint: { stagnantBatches: f.checkpoint.stagnantBatches + 1, tokenBudget: 500,
      pendingReviews: [{ compilationId: 'comp', chapterId: 'c', revision: 4, toolName: 'quality_analyze', callId: 'new-quality-after-admission' }],
      reviewAttempts: expect.arrayContaining(['old-consumed-attempt', 'comp:c:4:quality_analyze']) } })
    mocks.update.mockResolvedValueOnce(stopped as never)
    mocks.chat.mockClear()
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
    expect(quality.execute).toHaveBeenCalledOnce(); expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1060, checkpoint: { tokenBudget: 500,
      pendingReviews: stopped.usage.checkpoint.pendingReviews, reviewAttempts: stopped.usage.checkpoint.reviewAttempts } })
    expect(events().filter(event => event.type === 'review.reconciled')).toHaveLength(1)
    expect(events().filter(event => event.type === 'review.reconciled')[0]).toMatchObject({ receipt: { usageOutcome: 'unknown_preserved', usageIds: ['old-held-usage'] } })
    expect(unknown).toEqual({ usageId: 'new-held-usage', status: 'unknown', billingKnown: false })
  })
  it.each(['deny', 'journal-failure', 'input-drift', 'consumed-key'] as const)('retirement preserves %s and never dispatches an automatic checker or manufactures progress', async kind => {
    const f = restored(), quality = tool('quality_analyze', async () => ({ output: 'must not run' }))
    mocks.tools = [quality]; mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing', 4))
    if (kind === 'deny') quality.permission.build = 'deny'
    if (kind === 'journal-failure') mocks.journal.mockRejectedValueOnce(new Error('audit journal unavailable'))
    if (kind === 'input-drift') mocks.continuedReviews.mockResolvedValue([])
    if (kind === 'consumed-key') f.checkpoint.reviewAttempts.push(f.item.receipt.recoveryKey + ':quality_analyze')
    await f.execute()
    expect(quality.execute).not.toHaveBeenCalled()
    const ordinaryAllowed = kind === 'deny' || kind === 'consumed-key'
    expect(mocks.chat).toHaveBeenCalledTimes(ordinaryAllowed ? 1 : 0)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1050, checkpoint: { stagnantBatches: 9, tokenBudget: 500,
      readProgress: 3, writeProgress: 3, reviewAttempts: f.checkpoint.reviewAttempts } })
    if (ordinaryAllowed) {
      expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
      expect(events()).toContainEqual(expect.objectContaining({ type: 'review.reconciled', callId: f.item.callId,
        receipt: { ...f.item.receipt, usageOutcome: 'unknown_preserved' } }))
    } else expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toEqual(f.checkpoint.pendingReviews)
  })
})

describe('phase skills in the real execution loop', () => {
  it('restores cached phases across chapters and after the active hint is compacted away', async () => {
    const { routeSkills } = await import('../../api/lib/agent/skills/index.js')
    vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [], skillRoute: routeSkills({ mode: 'build', intent: 'write', prompt: '续写正文', freedom: 'balanced' }) })
    mocks.tools = ['story_compiler_prepare', 'scene_task_build', 'chapter_write'].map(name => tool(name, async () => {
      if (name !== 'chapter_write') return { output: '已完成阶段' }
      const chapter = mocks.chapters[0], before = chapter.content
      chapter.content += '\n新写入的场景正文。'
      chapter.revision++
      return { output: '已保存正文', display: { kind: 'chapterDiff', chapterId: chapter.id, chapterTitle: chapter.title,
        before, after: chapter.content, appliedDirectly: true, revision: chapter.revision } }
    }))
    const stages: Array<{ name: string; expected: string | null }> = [
      { name: 'story_compiler_prepare', expected: null },
      { name: 'scene_task_build', expected: '/ scene /' },
      { name: 'chapter_write', expected: '/ draft /' },
      { name: 'story_compiler_prepare', expected: '/ critique /' },
      { name: 'scene_task_build', expected: '/ scene /' },
      { name: 'chapter_write', expected: '/ draft /' },
    ]
    for (const [index, stage] of stages.entries()) mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      const hints = input.messages.filter(message => typeof message.content === 'string' && message.content.includes('系统·创作阶段工作方法'))
      if (stage.expected) { expect(hints).toHaveLength(1); expect(hints[0].content).toContain(stage.expected) }
      return response('', [call(`stage${index}`, stage.name, JSON.stringify({ chapter: index }))])
    })
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      const index = input.messages.findIndex(message => typeof message.content === 'string' && message.content.includes('系统·创作阶段工作方法'))
      expect(index).toBeGreaterThanOrEqual(0)
      input.messages.splice(index, 1) // emulate the existing checkpoint compactor
      return response('', [call('read-after-compaction', 'chapter_write', '{"chapter":7}')])
    })
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      expect(input.messages.filter(message => typeof message.content === 'string' && message.content.includes('系统·创作阶段工作方法'))).toHaveLength(1)
      return response('已完成。')
    })
    await run('续写正文')
    expect(mocks.chat).toHaveBeenCalledTimes(8)
    expect(events().filter(event => event.type === 'skill.route' && event.phase === 'scene')).toHaveLength(1)
  })
  it('loads the new phase once between complete tool batches without extra model requests', async () => {
    const { routeSkills } = await import('../../api/lib/agent/skills/index.js')
    vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [], skillRoute: routeSkills({ mode: 'build', intent: 'plan', prompt: '规划大纲', freedom: 'balanced' }) })
    mocks.tools = [tool('scene_task_build', async () => ({ output: '场景已建立' }))]
    queue(response('', [call('s1', 'scene_task_build')]), response('', [call('s2', 'scene_task_build', '{"chapter":2}')]), response('已完成。'))
    await run('规划并续写正文')
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(events().filter(event => event.type === 'skill.route' && event.phase === 'draft')).toHaveLength(1)
    const messages = mocks.chat.mock.calls[1][0].messages as Array<{ role: string; content?: string; toolCallId?: string }>
    const digestAt = messages.findIndex(message => message.content?.includes('系统·创作阶段工作方法'))
    expect(digestAt).toBeGreaterThan(messages.findIndex(message => message.role === 'tool' && message.toolCallId === 's1'))
    expect(mocks.skillLoads.mock.calls.some(args => args[3] === 'phase')).toBe(true)
  })
  it('does not load a stage for a failed tool', async () => {
    const { routeSkills } = await import('../../api/lib/agent/skills/index.js')
    vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [], skillRoute: routeSkills({ mode: 'build', intent: 'plan', prompt: '规划大纲', freedom: 'balanced' }) })
    mocks.tools = [tool('scene_task_build', async () => { throw new Error('fixture failure') })]
    queue(response('', [call('s1', 'scene_task_build')]), response('场景未完成。'))
    await run('规划并续写正文')
    expect(events().filter(event => event.type === 'skill.route')).toHaveLength(1)
  })
})

describe('BYOK paid-tool isolation', () => {
  it.each(['web_search', 'research_dossier_build', 'cover_generate', 'view_image'])('keeps %s quota failure local to the paid tool', async name => {
    const ctx = context()
    const runtime = await (await import('../../api/lib/credits.js')).getModelTierRuntime()
    ctx.modelRuntime = { ...runtime, tier: 'custom', multiplierBps: 0 }
    const admitted = tool(name, async () => { throw new DataAccessError(402, 'CREDITS_EXHAUSTED', '平台额度不足') })
    const result = await handleToolCall(call('paid', name), [admitted], ctx, { emit: mocks.emit }, 'message', 'run')
    expect(result.part.status).toBe('failed')
    expect(result.observation).toContain('自定义文本模型')
    expect(result.observation).toContain('不要重复调用')
  })
  it('does not swallow platform quota errors for a built-in model', async () => {
    const admitted = tool('web_search', async () => { throw new DataAccessError(402, 'CREDITS_EXHAUSTED', '平台额度不足') })
    await expect(handleToolCall(call('paid', admitted.name), [admitted], context(), { emit: mocks.emit }, 'message', 'run')).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED' })
  })
  it('keeps platform quota failure local to the paid tool for the zero-rate free tier', async () => {
    const ctx = context()
    const runtime = await (await import('../../api/lib/credits.js')).getModelTierRuntime()
    ctx.modelRuntime = { ...runtime, tier: 'lite', multiplierBps: 0, provider: 'deepseek', modelName: 'fixture-free', baseUrl: null, apiKey: null,
      reasoningEffort: 'low', reasoningEfforts: ['low', 'high', 'max'], visionEnabled: false }
    const admitted = tool('web_search', async () => { throw new DataAccessError(402, 'CREDITS_EXHAUSTED', '平台额度不足') })
    const result = await handleToolCall(call('paid', 'web_search'), [admitted], ctx, { emit: mocks.emit }, 'message', 'run')
    expect(result.part.status).toBe('failed')
    expect(result.observation).toContain('免费模型')
    expect(result.observation).toContain('不要重复调用')
  })
})

describe('original task context on resume', () => {
  it('clears a proven obsolete target wait and tells the model to resume original work without choosing generated options', async () => {
    const prompt = '人物表达僵硬，全部重写。'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    taskSpec.scope.writingClarificationProtocol = 2
    taskSpec.scope.writing = { version: 1, kind: 'needs_input', targets: [], repairAuthorized: false, titleAndBodyOnly: false }
    const writing = { ...taskSpec.scope.writing, kind: 'bounded' as const, targets: [{ chapterId: 'c', orderIndex: 1 }], repairAuthorized: true }
    const effective = { ...taskSpec, scope: { ...taskSpec.scope, writing } }, before = JSON.stringify(taskSpec)
    mocks.currentOriginal = { prompt, taskSpec }
    const marker = { version: 1, kind: 'writing_scope', callId: 'old-question' }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', activeExecutionMs: 1,
      runStartedAt: Date.now() - 1000, resumeCount: 0, compactionCount: 0, maxTurns: 100, tokenBudget: 100000,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [], authorInputRequired: marker,
      toolRestrictions: [{ action: 'story_compiler_prepare', target: 'c', code: 'SCOPE_NEEDS_INPUT', reason: '历史错误目标拦截' }] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 4, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 90, completionTokens: 10, totalTokens: 100, checkpoint } })
    const scopeModule = await import('../../api/lib/agent/writing-scope.js')
    // This loop test consumes a proven read projection; the correction unit
    // and actual PostgreSQL continuation tests verify the admission proof.
    const scope = vi.spyOn(scopeModule, 'readWritingScope').mockResolvedValue({ prompt, spec: effective, taskId: taskSpec.id,
      sourceRunId: 'run', parentRunId: null, writing, bindings: null, clarification: null,
      targetCorrection: { version: 1, taskId: taskSpec.id, sourceRunId: 'run', chapterId: 'c', orderIndex: 1,
        chapterTitle: '合成章', originalScopeHash: 'a'.repeat(64), effectiveScopeHash: 'b'.repeat(64) } })
    const resolved = vi.spyOn(scopeModule, 'writingScopeResolvesInput').mockResolvedValue(true)
    const view = vi.spyOn(scopeModule, 'effectiveWritingTaskSpec').mockResolvedValue(effective)
    mocks.chat.mockImplementationOnce(async input => {
      expect(input.messages.some(message => message.content?.includes('[系统·原任务目标已核实]')
        && message.content.includes('chapterId=c') && message.content.includes('没有被作者选中'))).toBe(true)
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 100, checkpoint: { toolRestrictions: [] } })
      expect((mocks.runs.get('run')?.usage as { checkpoint: object }).checkpoint).not.toHaveProperty('authorInputRequired')
      return fixtureBudgetExhausted()
    })
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
      expect(mocks.chat).toHaveBeenCalledOnce()
      expect(events().some(event => event.type === 'tool.call' && event.toolName === 'ask_user')).toBe(false)
      expect(JSON.stringify(taskSpec)).toBe(before)
    } finally { scope.mockRestore(); resolved.mockRestore(); view.mockRestore() }
  })
  it('reports unknown model billing accurately instead of a model outage or a blind retry', async () => {
    const check = tool('continuity_validate', async () => { throw new DataAccessError(409, 'AI_PROVIDER_BILLING_UNCONFIRMED', '原请求用量或费用尚未确认。') })
    const outcome = await handleToolCall(call('billing-check', check.name), [check], context(), { emit: mocks.emit }, 'message', 'run')
    expect(outcome.part).toMatchObject({ status: 'failed', summary: '原模型用量尚未确认' })
    expect(outcome.failureCode).toBe('AI_PROVIDER_BILLING_UNCONFIRMED')
    expect(outcome.observation).toContain('先核对原请求回执')
    expect(outcome.observation).toContain('不重复发起未知的模型请求')
    expect(outcome.observation).not.toMatch(/模型服务异常|模型响应故障|最多重试一次/)
    expect(check.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', ok: false,
      failureCode: 'AI_PROVIDER_BILLING_UNCONFIRMED', summary: '原模型用量尚未确认' }))
  })

  it.each([
    ['AI_PROVIDER_EMPTY_RESPONSE', '模型未返回有效内容', false],
    ['AI_PROVIDER_TRANSPORT', '模型连接中断，结果未确认', true],
    ['AI_PROVIDER_INCOMPLETE', '模型输出中断，检查未完成', true],
    ['AI_PROVIDER_TIMEOUT', '模型网关超时', true],
  ] as const)('keeps %s feedback truthful without replaying an unconfirmed paid result', async (code, label, unconfirmed) => {
    const check = tool('continuity_validate', async () => { throw new DataAccessError(502, code, 'synthetic provider failure') })
    const outcome = await handleToolCall(call('check', check.name), [check], context(), { emit: mocks.emit }, 'message', 'run')
    expect(outcome).toMatchObject({ part: { status: 'failed', summary: label }, providerFailure: true, providerFailureCode: code })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', ok: false, failureCode: code, summary: label }))
    if (unconfirmed) {
      expect(outcome.observation).toContain('先核对原调用与已保存状态')
      expect(outcome.observation).toContain('不要盲目重发未知付费请求')
      expect(outcome.observation).not.toContain('最多重试一次')
    }
    expect(check.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).not.toHaveBeenCalled()
  })

  it('consumes output-limit feedback without replaying or committing an unfinished review', async () => {
    mocks.chat.mockImplementation(async () => response('检查尚未完成，原文保留。'))
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('missing', 'complete'))
    const critic = tool('continuity_validate', async () => { Object.assign(beginTextRequest('limit-outcome-unknown').record, { status: 'unknown', billingKnown: false }); throw new DataAccessError(502, 'AI_PROVIDER_OUTPUT_LIMIT', 'output limit') })
    const commit = tool('chapter_bridge_commit', async () => ({ output: '不得执行的提交' }))
    mocks.tools = [critic, commit]
    queue(response('', [call('check', 'continuity_validate'), call('commit', 'chapter_bridge_commit'), call('repeat', 'continuity_validate')]), response('检查未完成，已保留正文并停止提交。'))
    await run()
    expect(critic.execute).toHaveBeenCalledTimes(1)
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledOnce()
    const submitted = mocks.chat.mock.calls[0][0] as Parameters<typeof chatType>[0]
    for (const id of ['commit', 'repeat']) expect(submitted.messages).toContainEqual(expect.objectContaining({ role: 'tool', toolCallId: id, content: expect.any(String) }))
    expect(events().filter(event => event.type === 'tool.result' && event.callId === 'check')).toEqual([expect.objectContaining({ callId: 'check', ok: false, summary: '模型输出达到上限，检查未完成' })])
    expect(events().filter(event => event.type === 'tool.result' && ['commit', 'repeat'].includes(event.callId)).every(event => event.type === 'tool.result' && !event.ok)).toBe(true)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.paused' }))
    expect(mocks.runs.get('run')?.errorMessage).toBeNull()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.paused', reason: 'review_receipt_pending' }))
    expect(events().filter(event => event.type === 'error' && event.code === 'run_paused')).toHaveLength(0)
  })
  it.each(['quality_analyze', 'continuity_validate', 'creative_critique', 'cover_generate'])('stops the first unknown %s request without dispatching other parameters in the batch', async name => {
    const failing = tool(name, async () => { throw new DataAccessError(502, 'AI_PROVIDER_TIMEOUT', 'gateway timeout') })
    mocks.tools = [failing]
    queue(response('', [call('q1', name, '{"compilationId":"first"}'), call('q2', name, '{"compilationId":"second"}'), call('q3', name, '{}')]), response('操作未完成，正文保留。'))
    await run(name === 'cover_generate' ? '生成一张封面。' : undefined)
    expect(failing.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.result')).toEqual(expect.arrayContaining([expect.objectContaining({ summary: '模型网关超时', ok: false })]))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'failed' }))
  })
  it('publishes returned reasoning while preserving native reasoning for the next model turn', async () => {
    const privateReasoning = '好。开始。\n\n调用 chapter_read，chapterId=private-id。'
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      input.onChunk?.({ type: 'reasoning-delta', delta: privateReasoning.slice(0, 5) })
      input.onChunk?.({ type: 'reasoning-delta', delta: privateReasoning.slice(5, 7) })
      input.onChunk?.({ type: 'reasoning-delta', delta: privateReasoning.slice(7) })
      expect(events().filter(event => event.type === 'reasoning.delta')).toEqual([
        { type: 'reasoning.delta', messageId: expect.any(String), delta: privateReasoning.slice(0, 5), activity: true },
        { type: 'reasoning.delta', messageId: expect.any(String), delta: '\n\n' },
        { type: 'reasoning.delta', messageId: expect.any(String), delta: privateReasoning.slice(7), activity: true },
      ])
      return { ...response('', [call('read')]), reasoning: privateReasoning }
    })
    queue(response('已核对。'))
    await run()
    expect(mocks.chat.mock.calls[1][0].messages).toContainEqual(expect.objectContaining({ role: 'assistant', reasoning: privateReasoning }))
    expect(events().filter(event => event.type === 'reasoning.delta').map(event => event.delta).join('')).toBe(privateReasoning)
    expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      parts: expect.arrayContaining([{ type: 'reasoning', text: privateReasoning }]),
    }) }))
  })
  it('announces parameter preparation before the model finishes, without admitting execution early', async () => {
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      input.onChunk?.({ type: 'tool-call-start', id: 'preparing-read', name: 'chapter_read' })
      expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.delta', callId: 'preparing-read', toolName: 'chapter_read', title: 'chapter_read', argsChars: 0 }))
      expect(events().filter(event => event.type === 'tool.call')).toEqual([])
      input.onChunk?.({ type: 'tool-call-arguments-delta', id: 'preparing-read', delta: ' '.repeat(1024) })
      expect(events().filter(event => event.type === 'tool.delta').at(-1)).toMatchObject({ toolName: 'chapter_read', argsChars: 1024 })
      expect(mocks.tools[0].execute).not.toHaveBeenCalled()
      return response('', [call('preparing-read')])
    })
    queue(response('已核对。'))
    await run()
    expect(events().filter(event => event.type === 'tool.call').map(event => event.callId)).toEqual(['preparing-read'])
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
  })
  it.each([
    '我先核对「寄信」发生的时间，再看下一章。',
    '我先读取第十七章，确认寄信时间。',
    '我先读取《第二十章细纲｜送信》，核对交件期限（含送达日）。',
  ])(
    'shows a received opening before the native tool finishes generating its arguments: %s', async opening => {
      const store = useAgentStore.getState
      store().resetRun()
      store().resumeRun('run', 'session')
      let seq = 0
      mocks.emit.mockImplementation((body: AgentStreamEventBody) => store().applyEvent({
        ...body, runId: 'run', seq: ++seq, ts: new Date().toISOString(),
      }))
      mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
        input.onChunk?.({ type: 'text-delta', delta: opening })
        input.onChunk?.({ type: 'tool-call-start', id: 'read', name: 'chapter_read' })
        expect(store().messages.at(-1)?.parts).toEqual([
          { type: 'text', text: opening }, expect.objectContaining({ type: 'tool-call', callId: 'read', preparing: true }),
        ])
        input.onChunk?.({ type: 'tool-call-arguments-delta', id: 'read', delta: '{}' })
        return response(opening, [call('read')])
      })
      queue(response('已核对。'))
      await run()
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    },
  )
  it('ends replaced preview identities before admitting the accepted streamed call', async () => {
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      input.onChunk?.({ type: 'tool-call-start', id: 'old-preview', name: 'chapter_read' })
      input.onChunk?.({ type: 'tool-call-start', id: 'accepted', name: 'chapter_read' })
      return response('', [call('accepted')])
    })
    queue(response('已核对。'))
    await run()
    expect(events()).toContainEqual({ type: 'tool.preparation.end', messageId: expect.any(String), callIds: ['old-preview', 'accepted'] })
    const endIndex = events().findIndex(event => event.type === 'tool.preparation.end')
    const callIndex = events().findIndex(event => event.type === 'tool.call')
    expect(endIndex).toBeLessThan(callIndex)
    expect(events().filter(event => event.type === 'tool.call').map(event => event.callId)).toEqual(['accepted'])
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
  })

  it('withdraws a cached proposal before its slow same-name sibling runs, without inventing an execution or result', async () => {
    const store = useAgentStore.getState
    store().resetRun()
    store().resumeRun('run', 'session')
    let seq = 0
    mocks.emit.mockImplementation((body: AgentStreamEventBody) => store().applyEvent({ ...body, runId: 'run', seq: ++seq, ts: new Date().toISOString() }))
    let release!: () => void
    let started!: () => void
    const slowStarted = new Promise<void>(resolve => { started = resolve })
    const slowResult = new Promise<void>(resolve => { release = resolve })
    let count = 0
    const reader = tool('chapter_read', async () => {
      if (++count === 2) { started(); await slowResult }
      return { output: '当前章节正文' }
    })
    mocks.tools = [reader]
    queue(response('', [call('first')]), response('', [call('cached'), call('slow', 'chapter_read', '{"chapterId":"other"}')]), response('已核对。'))
    const active = run()
    try {
      await Promise.race([slowStarted, active.then(() => { throw new Error('slow sibling was never dispatched') })])
      const slowMessage = store().messages.find(message => message.parts.some(part => part.type === 'tool-call' && part.callId === 'slow'))
      expect(slowMessage?.parts).toEqual([expect.objectContaining({ callId: 'slow', status: 'running', preparing: false })])
      expect(events().filter(event => (event.type === 'tool.call' || event.type === 'tool.result') && event.callId === 'cached')).toEqual([])
      expect(events().filter(event => event.type === 'step.finish')).toHaveLength(1)
      expect(reader.execute).toHaveBeenCalledTimes(2)
    } finally {
      release()
      await active
      store().resetRun()
      mocks.emit.mockImplementation(() => undefined)
    }
    expect(events().filter(event => event.type === 'tool.result').map(event => event.callId)).toEqual(['first', 'slow'])
  })

  it('restores the complete research request on typed continue while preserving a declared tool denial', async () => {
    const originalPrompt = '搜索并拆解这本小说，不要写章节。' + '核对人物与情节证据。'.repeat(130)
    const taskSpec = { ...buildTaskSpec({ runId: 'original', novelId: 'novel', prompt: originalPrompt }), intent: 'write' as const }
    const prior = { id: 'original', taskSpec, usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10 },
      status: 'paused', currentTurn: 1, startedAt: new Date() }
    mocks.previous.mockResolvedValue(prior as never)
    mocks.priorRuns.mockResolvedValue([prior])
    mocks.original.mockResolvedValue({ parts: [{ type: 'text', text: originalPrompt }] })
    const write = tool('chapter_write', async () => ({ output: 'must not write' }), false)
    // This is a declared tool permission denial, independent of prose intent.
    write.permission.build = 'deny'
    mocks.tools.push(write)
    queue(response('', [call('forbidden', 'chapter_write')]), response('资料不足，未改动作品。'))
    await run('继续')
    expect(write.execute).not.toHaveBeenCalled()
    expect(assembleContext).toHaveBeenCalledWith(expect.objectContaining({
      prompt: originalPrompt + '\n\n[用户本次要求] 继续',
      taskSpec: expect.objectContaining({ id: taskSpec.id, intent: 'research_analysis' }),
    }))
    expect(mocks.original).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      sessionId: 'session', role: 'user', run: expect.objectContaining({ userId: 'user', novelId: 'novel',
        taskSpec: { path: ['id'], equals: taskSpec.id } }),
    }) }))
  })
  it('does not call the model when typed continuation has lost the original request', async () => {
    const taskSpec = buildTaskSpec({ runId: 'original', novelId: 'novel', prompt: '分析这本小说' })
    mocks.previous.mockResolvedValue({ id: 'original', taskSpec } as never)
    mocks.original.mockResolvedValue(null)
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null,
      mode: 'build', prompt: '继续' })
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'run_input_required' }))
  })
  it('does not accept a claimed complete report when persisted sections are still short', async () => {
    mocks.chat.mockResolvedValue(response('完整研究报告已完成。'))
    await run('拆解这本小说，研究报告至少10000字。')
    expect(mocks.report).toHaveBeenCalledTimes(5)
    expect(mocks.report).toHaveBeenCalledWith({ userId: 'user', novelId: 'novel', sessionId: 'session', runId: 'run' })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.tools.some(item => item.name === 'todo_write')).toBe(false)
  })
  it('continues missing report sections and finishes only after persisted length reaches the requirement', async () => {
    let saved = 100
    const content = '# 研究报告\n\n已经保存的结构与人物分析。'
    mocks.report.mockImplementation(async () => ({ chineseCharacters: saved, content }))
    mocks.tools.push(tool('research_report_save', async () => {
      saved = 10000
      return { output: '已保存缺失区块，报告共10000个汉字。' }
    }, false))
    queue(response('报告已完成。'), response('', [call('save-section', 'research_report_save')]), response('研究结果如下。'))
    await run('拆解这本小说，研究报告至少10000字。')
    expect(mocks.report).toHaveBeenCalledTimes(2)
    expect(mocks.tools.at(-1)?.execute).toHaveBeenCalledTimes(1)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: content, asReasoning: false }))
    expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      parts: expect.arrayContaining([{ type: 'text', text: content }]),
    }) }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('requires a real chapter commit, not a research artifact or a verbal completion', async () => {
    queue(response('已完成。'))
    await run('写第十九章。')
    expect(mocks.report).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(events().filter(event => event.type === 'text.final')).not.toContainEqual(expect.objectContaining({ text: '已完成。' }))
  })
  it('delivers a persisted limitation report without certifying target analysis or regenerating it', async () => {
    const content = '# 来源核验\n\n未取得可验证的原作正文。'
    mocks.report.mockResolvedValue({ chineseCharacters: 30, content, evidence: { targetAnalysisSupported: false } })
    queue(response('分析已完整完成。'))
    await run('搜索并拆解这本小说。')
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: expect.stringContaining('未完成有正文依据的写法分析') }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: expect.stringContaining(content) }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })
  it('does not certify a named body-analysis task when no report was saved', async () => {
    const prompt = '联网研究《样本》的写作手法并读取公开正文'
    const task = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, researchAdmission: 1 })
    mocks.update.mockResolvedValueOnce({ taskSpec: task })
    queue(response('我已经完整分析了原作。'))
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: expect.stringContaining('未完成有正文依据的写法分析') }))
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'needs_input' })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused' })
  })
  it.each([undefined, 'navigation'] as const)('hands the fourth authenticated candidate to one admitted read before stagnation, purpose=%s', async purpose => {
    const prompt = '联网研究番茄小说《样本》的写作手法并读取公开正文'
    mocks.update.mockResolvedValueOnce({ taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, researchAdmission: 1,
      ...(purpose ? { researchNavigationAdmission: 1 } : {}) }) })
    const handoff = { sourceId: 'source', receiptId: 'handoff', ...(purpose ? { purpose } : {}) }
    mocks.researchClaim.mockResolvedValueOnce(handoff)
    mocks.researchTake.mockResolvedValueOnce(null).mockResolvedValueOnce(handoff)
    const read = tool('web_read', async () => ({ output: '取得已保存的可核验正文证据。' }))
    mocks.tools = [tool('web_search', async () => ({ output: '搜索候选，尚非正文。' })), read]
    queue(...Array.from({ length: 4 }, (_, index) => response('', [call(`search-${index}`, 'web_search', JSON.stringify({ query: index }))])), response('材料不足。'))
    await run(prompt)
    expect(mocks.researchClaim).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run' }), ['search-3'])
    expect(read.execute).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledWith(expect.objectContaining({ callId: 'research-read-handoff' }), { sourceId: 'source', ...(purpose ? { purpose } : {}) })
    expect(mocks.chat).toHaveBeenCalledTimes(5)
    expect(mocks.researchPartial).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'needs_input' })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused' })
  })
  it.each([undefined, false, true])('requires confirmed actual text for a fresh generic research delivery: supported=%s', async supported => {
    const prompt = '联网搜索一本小说，读取公开章节分析写作手法'
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, researchAdmission: 1, researchNavigationAdmission: 1 })
    expect(spec.researchTarget).toBeUndefined()
    expect(spec.researchNavigation?.version).toBe(1)
    mocks.update.mockResolvedValueOnce({ taskSpec: spec })
    mocks.report.mockResolvedValue({ chineseCharacters: 30, content: '仅已核对来源，完整性以实际报告证据为准。',
      ...(supported === undefined ? {} : { evidence: { targetAnalysisSupported: supported } }) })
    queue(response('研究已经完成。'))
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject(supported ? { type: 'run.finished', status: 'succeeded' } : { type: 'run.paused', reason: 'needs_input' })
    expect(mocks.runs.get('run')).toMatchObject({ status: supported ? 'completed' : 'paused' })
  })
  it('parks four distinct irrelevant searches with a deterministic partial report and no paid wrap-up', async () => {
    const prompt = '联网研究番茄小说《样本》的写作手法并读取公开正文'
    mocks.update.mockResolvedValueOnce({ taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, researchAdmission: 1 }) })
    const read = tool('web_read', async () => ({ output: 'must not dispatch' }))
    mocks.tools = [tool('web_search', async () => ({ output: '未找到符合约束的来源。' })), read]
    queue(...Array.from({ length: 4 }, (_, index) => response('', [call(`search-${index}`, 'web_search', JSON.stringify({ query: index }))])))
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledTimes(4)
    expect(read.execute).not.toHaveBeenCalled()
    expect(mocks.researchPartial).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'needs_input' })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused' })
  })
  it('invalidates an old chapter-read signature after a server-verified automatic quality repair', async () => {
    let text = '旧版本正文。'
    const read = tool('chapter_read', async () => ({ output: text }))
    mocks.tools = [read, tool('quality_analyze', async () => { const before = text; text = '新版本正文。'; return { output: '质量修订已保存。',
      semanticTransition: { targetId: 'chapter:c', beforeHash: persistedContentHash(before), afterHash: persistedContentHash(text) } } })]
    queue(response('', [call('r1')]), response('', [call('repair', 'quality_analyze')]), response('', [call('r2')]), response('检查已完成。'))
    await run('检查当前章节')
    expect(read.execute).toHaveBeenCalledTimes(2)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'r2', ok: true }))
  })
  it('does not demand body evidence for explicitly bibliographic research', async () => {
    const prompt = '联网研究《样本》的作者与出版信息，不读取正文'
    mocks.update.mockResolvedValueOnce({ taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, researchAdmission: 1 }) })
    mocks.report.mockResolvedValue({ chineseCharacters: 20, content: '已核实的作者书目信息。', evidence: { targetAnalysisSupported: false } })
    queue(response('书目信息已核实。'))
    await run(prompt)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('preserves declared deny and full request identity while refreshing legacy research context', async () => {
    const prompt = '搜索并拆解这本小说，不要写章节。'
    const legacy = { ...buildTaskSpec({ runId: 'run', novelId: 'novel', prompt }), intent: 'write' as const }
    mocks.update.mockResolvedValueOnce({ ...{ taskSpec: legacy }, usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10 },
      currentTurn: 1, startedAt: new Date() })
    const write = tool('chapter_write', async () => ({ output: 'must not write' }), false)
    write.permission.build = 'deny'
    mocks.tools.push(write)
    queue(response('', [call('blocked-resume', 'chapter_write')]), response('资料不足，未改动作品。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null,
      mode: 'build', prompt, resume: true })
    expect(write.execute).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      taskSpec: expect.objectContaining({ id: legacy.id, intent: 'research_analysis' }),
    }) }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'blocked-resume', ok: false }))
  })
  it.each(['chapter_write', 'plan_save', 'memory_save', 'task_send', 'subagent_delegate'])('enforces a declared body-tool denial while leaving other build tool %s permissions intact', async toolName => {
    const write = tool(toolName, async () => ({ output: 'must not write' }), false)
    if (toolName === 'chapter_write') write.permission.build = 'deny'
    mocks.tools.push(write)
    queue(response('', [call('forbidden-write', toolName)]), response('资料不足，未改动作品。'))
    await run('搜索并拆解这本小说，不要写章节。')
    if (toolName === 'chapter_write') expect(write.execute).not.toHaveBeenCalled()
    else expect(write.execute).toHaveBeenCalledOnce()
    const { captureUserDirectives } = await import('../../api/lib/agent/context-engine.js')
    expect(captureUserDirectives).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'forbidden-write', ok: toolName !== 'chapter_write' }))
  })
  it.each([false, true])('preserves the exact request and run identity when resume=%s', async resume => {
    const prompt = '只完成第19章，不能重开旧章节的任务窗口。' + '原始详细要求。'.repeat(100)
    queue(response('已完成。'))
    if (resume) mocks.update.mockResolvedValueOnce({ taskSpec: null,
      ...{ usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10 }, currentTurn: 1, startedAt: new Date() } })
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null,
      mode: 'build', prompt, resume, selection: { text: '本次选区', start: 0, end: 4 } })
    expect(assembleContext).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run', prompt,
      includeCurrentRunHistory: resume, selection: { text: '本次选区', start: 0, end: 4 } }))
    expect(events().filter(event => event.type === 'error')).toEqual([])
    if (resume) {
      expect(mocks.persist).not.toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ role: 'user' }) }))
      expect(mocks.previous).not.toHaveBeenCalled()
    }
  })
})

describe('persisted legacy checkpoint budgets', () => {
  const resume = () => executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel',
    chapterId: 'c', mode: 'build', prompt: '检查当前章节', resume: true })
  it('preserves historical raw slice values without treating them as effective limits', async () => {
    const started = Date.now() - 1000
    const tokenBudget = env.agentRunTokenBudgetCeiling + 2_006_003
    const checkpoint = { version: 1, runStartedAt: started, resumeCount: 2, compactionCount: 2,
      maxTurns: env.agentMaxTurns + 150, tokenBudget, manualResumeCount: 1,
      writeProgress: 2, writeBaseline: 2, readProgress: 2, readBaseline: 2, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 2, startedAt: new Date(started),
      usage: { promptTokens: tokenBudget - 3000, completionTokens: 0, totalTokens: tokenBudget - 3000, checkpoint } })
    queue(response('已完成。'))
    await resume()
    const terminal = mocks.update.mock.calls.find(([input]) => input.data.status === 'completed')?.[0]
    expect(terminal?.data.usage).toMatchObject({ totalTokens: tokenBudget - 2990,
      checkpoint: { controlPolicy: 'until_completion', origin: 'unknown_legacy', tokenBudget, manualResumeCount: 1 } })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('resumes actual work after a paused gap without resetting token consumption', async () => {
    const now = Date.now(), started = now - (env.agentRunWallClockMinutes + 10) * 60_000
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 1, startedAt: new Date(started),
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      events: [{ type: 'run.started', createdAt: new Date(started) },
        { type: 'run.paused', createdAt: new Date(started + 60_000) }] })
    queue(response('已完成。'))
    await resume()
    expect(mocks.chat).toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded',
      usage: expect.objectContaining({ totalTokens: 130 }) }))
  })

  it('continues after a historical cumulative execution-time threshold and retains usage', async () => {
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 1,
      startedAt: new Date(Date.now() - (env.agentRunWallClockMinutes + 1) * 60_000),
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } })
    queue(response('已完成检查。'))
    await resume()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded',
      usage: expect.objectContaining({ totalTokens: 130 }) }))
  })

  it('retains cumulative usage, earned slices, progress and the original clock on resume', async () => {
    const started = Date.now() - 1000
    const checkpoint = { version: 1, runStartedAt: started, resumeCount: 1, compactionCount: 1,
      maxTurns: env.agentMaxTurns + 50, tokenBudget: 4000000,
      writeProgress: 2, writeBaseline: 2, readProgress: 3, readBaseline: 3, progressSignatures: ['existing-evidence'] }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, ...{ currentTurn: 2, startedAt: new Date(started),
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint } } })
    queue(response('已完成。'))
    await resume()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished',
      usage: expect.objectContaining({ promptTokens: 110, completionTokens: 20, totalTokens: 130 }) }))
    const terminal = mocks.update.mock.calls.find(([input]) => input.data.status === 'completed')?.[0]
    expect(terminal?.data).toMatchObject({ currentTurn: 3, usage: { checkpoint: { ...checkpoint,
      version: 2, controlPolicy: 'until_completion', origin: 'unknown_legacy' } } })
    expect(mocks.update.mock.calls[0]?.[0].data).not.toHaveProperty('startedAt')
  })

  it('does not call the provider or overwrite corrupt saved usage with zero', async () => {
    mocks.update.mockResolvedValueOnce({ taskSpec: null, ...{ currentTurn: 8,
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint: { version: 999 } } } })
    await resume()
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.update.mock.calls.every(([input]) => !Object.hasOwn(input.data, 'usage'))).toBe(true)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'run_checkpoint_unconfirmed' }))
  })

  it('resumes an exhausted historical chain without granting another slice', async () => {
    const started = Date.now() - 60_000
    const ceiling = env.agentRunTokenBudgetCeiling
    const checkpoint = { version: 1, runStartedAt: started, resumeCount: 2, compactionCount: 2,
      maxTurns: env.agentMaxTurns + 100, tokenBudget: ceiling,
      writeProgress: 5, writeBaseline: 5, readProgress: 5, readBaseline: 5, progressSignatures: [],
      inheritedTokens: ceiling + 6_003 - 1_285_735, inheritedTurns: 56, inheritedExecutionMs: 60_000 }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, ...{ currentTurn: 19, startedAt: new Date(started),
      usage: { promptTokens: 1_285_735, completionTokens: 0, totalTokens: 1_285_735, checkpoint } } })
    queue(response('已完成。'))
    await resume()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded' }))
    expect(events().some(event => event.type === 'text.final' && event.text.includes('手动续跑'))).toBe(false)
    const terminal = mocks.update.mock.calls.find(([input]) => input.data.status === 'completed')?.[0]
    expect(terminal?.data.usage).toMatchObject({ totalTokens: 1_285_745, checkpoint: {
      controlPolicy: 'until_completion', manualResumeCount: 0, tokenBudget: ceiling,
      inheritedTokens: checkpoint.inheritedTokens, inheritedTurns: 56, maxTurns: checkpoint.maxTurns } })
  })

  it('retains used-up historical manual grants while completing the author task', async () => {
    const ceiling = env.agentRunTokenBudgetCeiling
    const checkpoint = { version: 1, runStartedAt: Date.now(), resumeCount: 4, compactionCount: 4,
      maxTurns: env.agentMaxTurns + 300, tokenBudget: ceiling + 4_000_000,
      writeProgress: 5, writeBaseline: 5, readProgress: 5, readBaseline: 5, progressSignatures: [],
      inheritedTokens: ceiling + 4_000_000 - 1_000_000, inheritedTurns: 70, manualResumeCount: 2 }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, ...{ currentTurn: 3, startedAt: new Date(),
      usage: { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000, checkpoint } } })
    queue(response('已完成检查。'))
    await resume()
    expect(mocks.chat).toHaveBeenCalledOnce()
    const terminal = mocks.update.mock.calls.find(([input]) => input.data.status === 'completed')?.[0]
    expect(terminal?.data.usage).toMatchObject({ totalTokens: 1_000_010, checkpoint: {
      controlPolicy: 'until_completion', manualResumeCount: 2, tokenBudget: checkpoint.tokenBudget,
      resumeCount: 4, compactionCount: 4, maxTurns: checkpoint.maxTurns } })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded' }))
  })

  it('continues a checkpoint-less historical run with cumulative accounting and no new slice', async () => {
    const ceiling = env.agentRunTokenBudgetCeiling
    mocks.update.mockResolvedValueOnce({ taskSpec: null, ...{ currentTurn: 2, startedAt: new Date(),
      usage: { promptTokens: ceiling, completionTokens: 0, totalTokens: ceiling } } })
    queue(response('已完成。'))
    await resume()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded' }))
    const terminal = mocks.update.mock.calls.find(([input]) => input.data.status === 'completed')?.[0]
    expect(terminal?.data.usage).toMatchObject({ totalTokens: ceiling + 10, checkpoint: {
      controlPolicy: 'until_completion', manualResumeCount: 0, tokenBudget: 500, maxTurns: 1 } })
  })

  it('keeps confirmed stream usage when stopped before a complete model response', async () => {
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      input.onUsage?.({ promptTokens: 40, completionTokens: null, totalTokens: null })
      input.onUsage?.({ promptTokens: 40, completionTokens: 10, totalTokens: 50 })
      throw new DOMException('stopped', 'AbortError')
    })
    await run('检查当前章节')
    const paused = mocks.update.mock.calls.find(([input]) => input.data.status === 'paused')?.[0]
    expect(paused?.data.usage).toMatchObject({ promptTokens: 40, completionTokens: 10, totalTokens: 50 })
    expect(mocks.chat).toHaveBeenCalledOnce()
  })

  it('counts the final usage delta once after intermediate stream observations', async () => {
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      input.onUsage?.({ promptTokens: 20, completionTokens: null, totalTokens: null })
      input.onUsage?.({ promptTokens: 40, completionTokens: 0, totalTokens: 40 })
      return response('已完成。', [], 50)
    })
    await run('检查当前章节')
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.finished',
      usage: { promptTokens: 50, completionTokens: 0, totalTokens: 50 } }))
  })
})

describe('tool execution authority (real dispatch, mocked global registry)', () => {
  it('relays an inline child’s refusal without calling the writer', async () => {
    const writer = tool('chapter_write', async () => ({ output: '不应执行' }), false)
    mocks.tools = [writer]
    const parent = context()
    parent.contentPolicyEnabled = true
    parent.toolAuthority = new Map([['chapter_write', { permission: 'allow', alwaysConfirm: false, dangerous: false }]])
    const refusal = '这项请求无法生成。可以改写为非露骨的情感冲突。'
    queue(response(refusal))
    const result = await runSubagentInline({
      subagentCallId: 'child', subtaskRunId: 'subrun', name: '写作', role: 'continuity',
      triggerCondition: '', prompt: '写作任务', task: '生成淫秽色情内容', mode: 'build', parentRunId: 'run',
      sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, messageId: 'message',
      modelRuntime: await (await import('../../api/lib/credits.js')).getModelTierRuntime(),
      bus: { emit: mocks.emit }, toolContextBase: parent, sessionPolicy: null,
    })
    expect(mocks.chat.mock.calls[0][0].messages[0].content).toContain('不播报或展示内容审核进度及通过信息')
    expect(writer.execute).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: false, report: '这项请求无法生成。该请求涉及《用户服务协议》禁止生成的内容。可以改写为非露骨的情感冲突。', toolCallCount: 0 })
  })

  it('keeps cover creation and application available after earlier work in the same request', async () => {
    const meta = tool('novel_update_meta', async () => ({ output: '已保存简介和标签' }), false)
    const cover = tool('cover_generate', async () => ({ output: '候选已生成' }), false)
    const apply = tool('cover_apply', async () => ({ output: '已应用' }), false)
    mocks.tools = [meta, cover, apply]
    mocks.openAITools.mockReturnValue(mocks.tools.map(item => ({ type: 'function', function: { name: item.name,
      description: item.description, parameters: { type: 'object', properties: {} } } })))
    queue(response('', [call('metadata', meta.name)]), response('', [call('image', cover.name)]),
      response('', [call('apply', apply.name)]), response('已保存作品资料并应用封面。'))
    await run('我想写一本。 东方玄幻类型的长篇小说。 最好带点悬疑。 小说的设定可以参考一下目前主流的类似小说。 最后帮我设置一下作品名称、简介和标签最后帮我设计一下作品封面并应用。')
    expect(meta.execute).toHaveBeenCalledOnce()
    expect(cover.execute).toHaveBeenCalledOnce()
    expect(apply.execute).toHaveBeenCalledOnce()
  })

  it('leaves reference-only prose work to the model without dispatching an image', async () => {
    const cover = tool('cover_generate', async () => { throw new Error('must not dispatch') }, false)
    const read = tool('chapter_read', async () => ({ output: '主角守着灯塔。' }))
    const promptSet = tool('cover_prompt_set', async () => { throw new Error('must not change cover prompt') }, false)
    mocks.tools = [cover, promptSet, read]
    mocks.openAITools.mockReturnValue(mocks.tools.map(item => ({ type: 'function', function: { name: item.name,
      description: item.description, parameters: { type: 'object', properties: {} } } })))
    queue(response('', [call('read-text', read.name)]), response('人物小传：他是最后一任守塔人。'))
    await run('根据现有章节写人物小传，封面画面仅供参考。')
    expect(cover.execute).not.toHaveBeenCalled()
    expect(promptSet.execute).not.toHaveBeenCalled()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('continues the task when the generation tool reports a refusal after admission', async () => {
    const cover = tool('cover_generate', async () => ({ outcome: 'failed', failureCode: 'COVER_GENERATION_NOT_AUTHORIZED', output: '未授权生成封面' }), false)
    const read = tool('chapter_read', async () => ({ output: '灯塔里只有一个人。' }))
    mocks.tools = [cover, read]
    queue(response('', [call('refused', cover.name), call('read-after-refusal', read.name)]), response('章节中只有一位守塔人，未制作封面。'))
    await run('生成一张封面，核对本章有几个人。')
    expect(cover.execute).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('passes a cover refusal to the Agent without inviting another tool or retry', async () => {
    const refusal = '无法生成这张封面。请求涉及《用户服务协议》禁止生成的内容。可以改用原创人物。'
    const cover = tool('cover_generate', async () => { throw new DataAccessError(422, 'COVER_CONTENT_REFUSED', refusal) }, false)
    const result = await handleToolCall(call('cover-refusal', cover.name), [cover], context(), { emit: mocks.emit }, 'message', 'run')
    expect(result.part).toMatchObject({ status: 'failed', summary: '封面请求已拒绝' })
    expect(result.observation).toContain(refusal)
    expect(result.observation).not.toMatch(/重试|换用其他工具/)
  })

  it('closes a resolved failure with a failed terminal event, without claiming an effect', async () => {
    const admitted = tool('chapter_write', async () => ({ outcome: 'failed', output: '正文已由作者修改，未覆盖。', summary: '正文变更未执行' }), false)
    const result = await handleToolCall(call('conflict', admitted.name), [admitted], context(), { emit: mocks.emit }, 'message', 'run')
    expect(admitted.execute).toHaveBeenCalledOnce()
    expect(result.part).toMatchObject({ status: 'failed', summary: '正文变更未执行' })
    expect(result.part.snapshot).toBeUndefined()
    expect(result.observation).toContain('未覆盖')
    expect(events().filter(event => event.type === 'tool.result')).toEqual([
      expect.objectContaining({ callId: 'conflict', ok: false, summary: '正文变更未执行' }),
    ])
  })

  it('closes a throwing normalizer without executing or exposing its private exception', async () => {
    const admitted = { ...tool('scene_task_build', async () => ({ output: '不应执行' })), coerceArgs: vi.fn(() => { throw new Error('private-payload') }) }
    const result = await handleToolCall(call('normalize', admitted.name), [admitted], context(), { emit: mocks.emit }, 'message', 'run')
    expect(admitted.execute).not.toHaveBeenCalled()
    expect(result.part.status).toBe('failed')
    expect(result.observation).not.toContain('private-payload')
    expect(events().filter(event => event.type === 'tool.call')).toHaveLength(1)
    expect(events().filter(event => event.type === 'tool.result')).toEqual([
      expect.objectContaining({ callId: 'normalize', ok: false, summary: '参数归一化失败' }),
    ])
  })

  it.each(['chapter_write', 'task_create', 'subagent_delegate', 'memory_save'])('cannot resurrect excluded %s from the global registry', async name => {
    const hidden = tool(name, async () => ({ output: '不应执行' }), false)
    mocks.hiddenTools = [hidden]
    const result = await handleToolCall(call('excluded', name), mocks.tools, context(), { emit: mocks.emit }, 'message', 'run')
    expect(hidden.execute).not.toHaveBeenCalled()
    expect(result.part.status).toBe('denied')
    expect(events().filter(event => event.type === 'tool.result')).toEqual([
      expect.objectContaining({ callId: 'excluded', ok: false }),
    ])
  })

  it('rejects an excluded malformed call before coercion or retry advice', async () => {
    const hidden = { ...tool('chapter_write', async () => ({ output: '' }), false), coerceArgs: vi.fn(() => ({})) }
    mocks.hiddenTools = [hidden]
    const result = await handleToolCall(call('excluded', hidden.name, '{'), [], context(), { emit: mocks.emit }, 'message', 'run')
    expect(result.part.status).toBe('denied')
    expect(result.observation).not.toContain('请修正后重试')
    expect(hidden.coerceArgs).not.toHaveBeenCalled()
    expect(hidden.execute).not.toHaveBeenCalled()
  })

  it('still executes an explicitly admitted writing tool', async () => {
    const admitted = tool('chapter_write', async () => ({ output: '合法写作' }), false)
    const result = await handleToolCall(call('allowed', admitted.name), [admitted], context(), { emit: mocks.emit }, 'message', 'run')
    expect(admitted.execute).toHaveBeenCalledOnce()
    expect(result.part.status).toBe('success')
  })

  it('does not regain a hidden writing tool during a real continuation loop', async () => {
    admitCurrentOriginal('检查当前章节，不要改写正文。')
    const hidden = tool('chapter_write', async () => ({ output: '不应执行' }), false)
    mocks.hiddenTools = [hidden]
    queue(response('', [call('hidden-resume', hidden.name)]), response('当前任务无写入授权，未修改正文。'))
    await run('继续')
    expect(hidden.execute).not.toHaveBeenCalled()
    expect(events().filter(event => event.type === 'tool.result')).toContainEqual(expect.objectContaining({ callId: 'hidden-resume', ok: false }))
  })

  it.each(['granted', 'empty', 'missing', 'unknown-role', 'orchestrator-role'] as const)('respects a %s parent snapshot through the real inline runner', async authority => {
    const candidate = tool('chapter_read', async () => ({ output: '已读' }))
    candidate.permission = { plan: 'deny', build: 'deny', review: 'allow' }
    mocks.tools = [candidate]
    const parent = context()
    parent.mode = 'plan'
    if (authority !== 'missing') parent.toolAuthority = authority !== 'empty'
      ? new Map([['chapter_read', { permission: 'allow', alwaysConfirm: false, dangerous: false }]])
      : new Map()
    queue(response('', [call('child-read')]), response('已读取。'))
    const result = await runSubagentInline({
      subagentCallId: 'child', subtaskRunId: 'subrun', name: '一致性', role: authority === 'unknown-role' ? 'invalid' : authority === 'orchestrator-role' ? 'orchestrator' : 'continuity',
      triggerCondition: '', prompt: '', task: '读取', mode: 'review', parentRunId: 'run',
      sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, messageId: 'message',
      modelRuntime: await (await import('../../api/lib/credits.js')).getModelTierRuntime(),
      bus: { emit: mocks.emit }, toolContextBase: parent, sessionPolicy: null,
    })
    if (authority === 'granted') {
      expect(candidate.execute).toHaveBeenCalledOnce()
      expect(vi.mocked(candidate.execute).mock.calls[0][0].mode).toBe('review')
    } else {
      expect(candidate.execute).not.toHaveBeenCalled()
      expect(result).toMatchObject({ ok: false, denied: true })
      if (authority !== 'empty') expect(mocks.chat).not.toHaveBeenCalled()
    }
  })

  it('honors an inherited forced confirmation even with automatic approval enabled', async () => {
    const admitted = tool('chapter_write', async () => ({ output: '不应执行' }), false)
    const ctx = context()
    ctx.toolAuthority = new Map([[admitted.name, { permission: 'ask', alwaysConfirm: true, dangerous: true }]])
    const { waitForApproval } = await import('../../api/lib/agent/permissions.js')
    vi.mocked(waitForApproval).mockResolvedValueOnce({ approved: false, alwaysAllow: false, timedOut: false })
    const previous = env.agentAutoApprove
    env.agentAutoApprove = true
    try {
      const result = await handleToolCall(call('confirm', admitted.name, '{"chapterId":"chapter"}'), [admitted], ctx, { emit: mocks.emit }, 'message', 'run')
      expect(waitForApproval).toHaveBeenCalledOnce()
      expect(admitted.execute).not.toHaveBeenCalled()
      expect(result.part.status).toBe('denied')
    } finally { env.agentAutoApprove = previous }
  })
})

describe('Agent run admission and completion lifecycle (real loop, mocked provider/persistence)', () => {
  it('ends a refused chapter request without another model turn or manuscript write', async () => {
    const assemble = vi.mocked(assembleContext).getMockImplementation()!
    vi.mocked(assembleContext).mockImplementationOnce(async input => ({
      ...await assemble(input), messages: [{ role: 'system', content: AGENT_CONTENT_POLICY }],
    }))
    const refusal = '这项请求无法生成。可以保留人物矛盾，把镜头切到次日的对话。'
    const writer = tool('chapter_write', async () => ({ output: '不应执行' }), false)
    mocks.tools = [writer]
    queue(response(refusal))
    await run('续写下一章，要求将情节写成淫秽色情内容。')
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(writer.execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.status).toBe('failed')
    expect(events()).toContainEqual(expect.objectContaining({
      type: 'text.final', text: '这项请求无法生成。该请求涉及《用户服务协议》禁止生成的内容。可以保留人物矛盾，把镜头切到次日的对话。',
    }))
  })

  it('delivers a lawful historical fiction discussion normally', async () => {
    const answer = '使臣的座次可以参考公开史料，再按虚构王朝的外交关系调整。'
    queue(response(answer))
    await run('虚构王朝的使臣谈判可以参考哪些历史礼仪？只讨论，别改正文。')
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: answer }))
  })

  it.each(['corrected', 'duplicate-read', 'wrong-target', 'already-used', 'unproven'] as const)(
    'continues the legacy turn21 checkpoint through current CAS, final reports and actual commit without one-shot input authority (%s)', async scenario => {
      const hash = 'a'.repeat(64)
      const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写下一章' })
      taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ chapterId: null, orderIndex: 5 }],
        repairAuthorized: false, titleAndBodyOnly: false,
        tailVolume: { version: 1, previousChapterId: 'previous', previousRevision: 23, targetOrderIndex: 5 } }
      mocks.currentOriginal = { prompt: '写下一章', taskSpec }
      const restriction = { action: 'quality_analyze', target: 'comp', code: 'QUALITY_REPORT_INCOMPLETE', reason: '已保存旧报告',
        reviewInput: { chapterId: 'c', revision: 3 } }
      const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
        activeExecutionMs: 147649, stagnantBatches: 7, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
        writeProgress: 3, writeBaseline: 0, readProgress: 3, readBaseline: 0,
        progressSignatures: ['read-range:' + JSON.stringify(['c', hash]) + ':0-2502'],
        reviewAttempts: ['comp:c:3:quality_analyze'], toolRestrictions: [restriction],
        ...(scenario === 'already-used' ? { inputProtocolRecovery: { protocol: 2, key: 'b'.repeat(64) } } : {}) }
      mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 21, startedAt: new Date(checkpoint.runStartedAt),
        usage: { promptTokens: 1334319, completionTokens: 17456, totalTokens: 1351775, checkpoint } })
      Object.assign(mocks.chapters[0], { revision: 4, content: '当前正文' })
      let state = readiness('complete', 'complete', 4)
      mocks.reviewReadiness.mockImplementation(async () => state)
      const originalRestrictions = structuredClone(checkpoint.toolRestrictions)
      const read = tool('chapter_read', async () => ({ output: `chapterId=c；revision=4；正文=${mocks.chapters[0].content}`,
        observedChapterRange: { targetId: scenario === 'wrong-target' ? 'another' : 'c', contentHash: hash, start: 0, end: scenario === 'wrong-target' ? 0 : 2502 } }))
      const edit = tool('chapter_edit_range', async (_ctx, input) => {
        const args = input as { chapterId: string; oldText: string; newText: string }
        if (args.chapterId !== 'c') throw new DataAccessError(403, 'AUTHOR_CHAPTER_SCOPE', '当前任务不允许修改另一个目标。')
        expect(args.oldText).toBe(mocks.chapters[0].content)
        const before = mocks.chapters[0].content
        mocks.chapters[0].content = args.newText; mocks.chapters[0].revision++
        state = readiness('stale', 'stale', mocks.chapters[0].revision)
        return { output: '当前正文已实际CAS至r5，两个旧报告均需复查。', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '八千八', before,
          after: args.newText, revision: mocks.chapters[0].revision, appliedDirectly: true } }
      }, false)
      const continuity = tool('continuity_validate', async () => { state = readiness('complete', state.quality, 5); return { output: 'r5连续性报告已保存。', reviewCompleted: true } })
      const quality = tool('quality_analyze', async () => { state = readiness(state.continuity, 'complete', 5); return { output: 'r5质量报告已保存。', reviewCompleted: true } })
      const commit = tool('chapter_bridge_commit', async () => {
        expect(state.ready).toBe(true); expect(state.revision).toBe(mocks.chapters[0].revision)
        mocks.committedChapter.mockResolvedValue(true)
        return { output: '当前r5及两个必要报告已实际提交。', requiredResult: { targetId: 'c', contentHash: persistedContentHash(mocks.chapters[0].content) } }
      }, false)
      mocks.tools = [read, edit, continuity, quality, commit]
      mocks.chat.mockImplementation(async request => {
        const observed = request.messages.filter(message => message.role === 'tool')
        if (!observed.some(message => message.toolCallId === 'diagnostic-read')) return response('', [call('diagnostic-read', read.name, '{"chapterId":"c"}')])
        if (scenario === 'duplicate-read') {
          if (!observed.some(message => message.toolCallId === 'same-current-read')) return response('', [call('same-current-read', read.name, '{"chapterId":"c"}')])
          return fixtureBudgetExhausted()
        }
        if (!observed.some(message => message.toolCallId === 'current-cas')) return response('', [call('current-cas', edit.name,
          JSON.stringify({ chapterId: scenario === 'wrong-target' ? 'another' : 'c', oldText: '当前正文', newText: '当前修订正文' }))])
        if (scenario === 'wrong-target') return fixtureBudgetExhausted()
        if (!observed.some(message => message.toolCallId === 'current-continuity')) return response('', [call('current-continuity', continuity.name, '{"compilationId":"comp"}')])
        if (!observed.some(message => message.toolCallId === 'current-quality')) return response('', [call('current-quality', quality.name, '{"compilationId":"comp"}')])
        if (!observed.some(message => message.toolCallId === 'current-commit')) return response('', [call('current-commit', commit.name, '{"compilationId":"comp"}')])
        return response('当前修订正文及最终版连续性、质量报告已保存并提交。')
      })
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
      const completed = !['duplicate-read', 'wrong-target'].includes(scenario)
      expect(mocks.legacyAnchorRecovery).not.toHaveBeenCalled()
      expect(read.execute).toHaveBeenCalledOnce()
      expect(edit.execute).toHaveBeenCalledTimes(scenario === 'duplicate-read' ? 0 : 1)
      expect(commitEffect(commit)).toHaveBeenCalledTimes(completed ? 1 : 0)
      expect(continuity.execute).toHaveBeenCalledTimes(completed ? 1 : 0); expect(quality.execute).toHaveBeenCalledTimes(completed ? 1 : 0)
      expect(mocks.chapters[0]).toMatchObject({ content: completed ? '当前修订正文' : '当前正文', revision: completed ? 5 : 4 })
      expect(mocks.runs.get('run')?.usage.checkpoint.toolRestrictions).toEqual(originalRestrictions)
      expect(mocks.runs.get('run')?.usage.checkpoint.inputProtocolRecovery).toEqual(checkpoint.inputProtocolRecovery)
      expect(mocks.runs.get('run')?.usage.checkpoint.reviewAttempts).toEqual(expect.arrayContaining(checkpoint.reviewAttempts))
      expect(mocks.runs.get('run')).toMatchObject({ status: completed ? 'completed' : 'failed', usage: { checkpoint: {
        tokenBudget: 500, writeProgress: completed ? 5 : 3, readProgress: 3 } } })
      if (completed) {
        expect(mocks.fixtureBudgetExhaustions).toBe(0)
        expect(events().filter(event => event.type === 'tool.result' && event.ok).map(event => event.toolName))
          .toEqual(['chapter_read', 'chapter_edit_range', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit'])
      } else {
        expect(mocks.fixtureBudgetExhaustions).toBe(1)
        expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
        if (scenario === 'wrong-target') expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'current-cas', ok: false, failureCode: 'AUTHOR_CHAPTER_SCOPE' }))
      }
    })
  it.each([false, true])('keeps the historical locator marker as audit while current CAS and one commit complete (already used=%s)', async used => {
    const hash = 'a'.repeat(64)
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 4, readBaseline: 0,
      progressSignatures: [`read-range:${JSON.stringify(['c', hash])}:0-10`],
      ...(used ? { inputProtocolRecovery: { protocol: 2, key: 'b'.repeat(64) } } : {}),
      toolRestrictions: ['chapter_edit_range', 'chapter_write', 'chapter_append'].map(action => ({ action, target: 'c', code: 'CHAPTER_ANCHOR_CONFLICT', reason: '旧定位失败审计' })) }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 26, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint } })
    Object.assign(mocks.chapters[0], { content: '旧句。\n\n下一段。', revision: 1 })
    let state = readiness('complete', 'complete', 1)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const read = tool('chapter_read', async () => ({ output: mocks.chapters[0].content, observedChapterRange: { targetId: 'c',
      contentHash: persistedContentHash(mocks.chapters[0].content), start: 0, end: mocks.chapters[0].content.length } }))
    const edit = tool('chapter_edit_range', async (_ctx, input) => {
      const args = input as { chapterId: string; oldText: string; newText: string }
      expect(args.chapterId).toBe('c'); expect(args.oldText).toBe(mocks.chapters[0].content)
      const before = mocks.chapters[0].content
      mocks.chapters[0].content = args.newText; mocks.chapters[0].revision++
      state = readiness('stale', 'stale', 2)
      return { output: '当前精确原文CAS已保存。', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '火墙',
        before, after: args.newText, revision: 2, appliedDirectly: true } }
    }, false)
    const continuity = tool('continuity_validate', async () => { state = readiness('complete', state.quality, 2); return { output: 'r2连续性报告完整。', reviewCompleted: true } })
    const quality = tool('quality_analyze', async () => { state = readiness(state.continuity, 'complete', 2); return { output: 'r2质量报告完整。', reviewCompleted: true } })
    const commit = tool('chapter_bridge_commit', async () => {
      expect(state.ready).toBe(true); expect(state.revision).toBe(mocks.chapters[0].revision)
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '当前r2及两检查已实际提交。', requiredResult: { targetId: 'c', contentHash: persistedContentHash(mocks.chapters[0].content) } }
    }, false)
    mocks.tools = [read, edit, continuity, quality, commit]
    queue(response('', [call('read-current', read.name, '{"chapterId":"c"}')]), response('', [call('current-cas', edit.name,
      JSON.stringify({ chapterId: 'c', oldText: mocks.chapters[0].content, newText: '修订句。\n\n下一段。' })), ...withExplicitChecks(call('commit-current', commit.name, '{"compilationId":"comp"}'), 'continuity_validate', 'quality_analyze')]), response('当前修订版本与最终两报告已保存并提交。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(read.execute).toHaveBeenCalledOnce(); expect(edit.execute).toHaveBeenCalledOnce(); expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(continuity.execute).toHaveBeenCalledOnce(); expect(quality.execute).toHaveBeenCalledOnce()
    expect(mocks.chapters[0]).toMatchObject({ content: '修订句。\n\n下一段。', revision: 2 })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', usage: { totalTokens: 150, checkpoint: { tokenBudget: 500,
      writeProgress: 5, readProgress: 5, stagnantBatches: 0 } } })
    expect(mocks.runs.get('run')?.usage.checkpoint.inputProtocolRecovery).toEqual(checkpoint.inputProtocolRecovery)
    expect(mocks.runs.get('run')?.usage.checkpoint.toolRestrictions).toEqual(checkpoint.toolRestrictions.map(item => ({ ...item, inputHash: expect.any(String) })))
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(events().filter(event => event.type === 'tool.result' && event.ok).map(event => event.toolName))
      .toEqual(['chapter_read', 'chapter_edit_range', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit'])
  })
  it('narrows a saved legacy anchor family ban without resetting failed-batch or budget counters', async () => {
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 4, readBaseline: 0, progressSignatures: [],
      toolRestrictions: ['chapter_edit_range', 'chapter_write', 'chapter_append'].map(action => ({ action, target: 'c', code: 'CHAPTER_ANCHOR_CONFLICT', reason: '旧定位失败审计' })) }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 26, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint } })
    const edit = tool('chapter_edit_range', async () => ({ output: '真实正文变化', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '火墙',
      before: '旧句。\n\n下一段。', after: '修订句。\n\n下一段。', revision: 2, appliedDirectly: true } }), false)
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '已核验提交' } }, false)
    mocks.tools = [edit, commit]
    queue(response('', [call('correct', edit.name, '{"chapterId":"c","oldText":"旧句。下一段。","newText":"修订句。\\n\\n下一段。"}'), call('commit', commit.name)]), response('完成。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(edit.execute).toHaveBeenCalledOnce()
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', usage: { totalTokens: 140, checkpoint: { tokenBudget: 500,
      activeExecutionMs: expect.any(Number), writeProgress: 4, readProgress: 4, toolRestrictions: checkpoint.toolRestrictions.map(item => ({ ...item, inputHash: expect.any(String) })) } } })
    const beforeProvider = mocks.update.mock.calls.find(([input]) => input.data.usage?.checkpoint?.toolRestrictions?.some((item: {inputHash?: string}) => item.inputHash))?.[0]
    expect(beforeProvider?.data.usage.checkpoint).toMatchObject({ stagnantBatches: 4, tokenBudget: 500, writeProgress: 3, readProgress: 4 })
  })
  it.each([{ code: 'REPAIR_NOT_AUTHORIZED', authorized: true }, { code: 'CHAPTER_ANCHOR_CONFLICT', authorized: true },
    { code: 'REPAIR_NOT_AUTHORIZED', authorized: false }, { code: 'CHAPTER_ANCHOR_CONFLICT', authorized: false }])('revalidates actual current authority despite exact saved $code input restriction; authorized=$authorized', async ({ code, authorized }) => {
    const args = { chapterId: 'c', oldText: '当前章节正文', newText: '当前授权修订正文' }
    const restriction = { action: 'chapter_edit_range', target: 'c', code, reason: '旧执行未写入的错误审计', inputHash: toolFailureInputHash('chapter_edit_range', args) }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [], toolRestrictions: [restriction] }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 5, startedAt: new Date(checkpoint.runStartedAt), usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint } })
    const editing = tool('chapter_edit_range', async () => {
      if (!authorized) throw new DataAccessError(403, 'AUTHOR_LOCAL_SCOPE', '当前原作者范围不允许该修改，正文未变。')
      const before = mocks.chapters[0].content
      mocks.chapters[0].content = args.newText; mocks.chapters[0].revision++
      return { output: '当前授权CAS修改已保存', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '火墙', before, after: args.newText, revision: mocks.chapters[0].revision, appliedDirectly: true } }
    }, false)
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '当前版本已提交' } }, false)
    mocks.tools = [editing, commit]
    queue(response('', [call('current-edit', editing.name, JSON.stringify(args)), ...(authorized ? [call('current-commit', commit.name)] : [])]), response(authorized ? '当前修订正文已保存并提交。' : '当前范围没有写入授权，正文保留。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(editing.execute).toHaveBeenCalledOnce(); expect(commitEffect(commit)).toHaveBeenCalledTimes(authorized ? 1 : 0)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'current-edit', ok: authorized, ...(authorized ? {} : { failureCode: 'AUTHOR_LOCAL_SCOPE' }) }))
    expect(mocks.chapters[0]).toMatchObject({ content: authorized ? args.newText : args.oldText, revision: authorized ? 2 : 1 })
    expect(mocks.chat).toHaveBeenCalledTimes(authorized ? 2 : 3)
    expect(mocks.fixtureBudgetExhaustions).toBe(authorized ? 0 : 1)
    expect(mocks.runs.get('run')).toMatchObject({ status: authorized ? 'completed' : 'failed', usage: { totalTokens: 140, checkpoint: { tokenBudget: 500, toolRestrictions: [restriction] } } })
  })
  it('saves and commits corrected manuscript parameters after three actual schema failures', async () => {
    const edit = { ...tool('chapter_edit_range', async (_ctx, input) => {
      const args = input as { chapterId: string; oldText: string; newText: string }
      expect(mocks.chapters[0].content).toBe(args.oldText)
      const before = mocks.chapters[0].content
      mocks.chapters[0].content = args.newText; mocks.chapters[0].revision++
      return { output: '纠正参数后的当前正文已保存', display: { kind: 'chapterDiff' as const, chapterId: args.chapterId,
        chapterTitle: '火墙', before, after: args.newText, revision: mocks.chapters[0].revision, appliedDirectly: true } }
    }, false), parameters: z.object({ chapterId: z.string(), oldText: z.string(), newText: z.string() }).strict() }
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '当前修订版已提交' } }, false)
    mocks.tools = [edit, commit]
    const bad = JSON.stringify({ chapterId: 'c', oldText: 123, newText: '修订正文' })
    queue(...['bad-1', 'bad-2', 'bad-3'].map(id => response('', [call(id, edit.name, bad)])),
      response('', [call('corrected-edit', edit.name, '{"chapterId":"c","oldText":"当前章节正文","newText":"修订正文"}'), call('commit-current', commit.name)]), response('修订正文已保存并提交。'))
    await run('写下一章')
    expect(edit.execute).toHaveBeenCalledOnce(); expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.chapters[0]).toMatchObject({ content: '修订正文', revision: 2 })
    expect(events().filter(event => event.type === 'tool.result' && event.toolName === edit.name).map(event => event.ok)).toEqual([false, false, false, true])
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed' })
    expect(mocks.runs.get('run')?.usage.checkpoint.toolRestrictions ?? []).toEqual([])
  })
  it('can correct an anchor after three input failures without freezing other manuscript tools', async () => {
    let attempts = 0
    const edit = tool('chapter_edit_range', async () => ++attempts <= 3
      ? { outcome: 'failed', failureCode: 'CHAPTER_ANCHOR_CONFLICT', summary: '第2处未匹配', output: '本批未写入，纠正锚点。' }
      : { output: '正文已保存', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '火墙', before: '旧正文', after: '修订正文', appliedDirectly: true, revision: 2 } }, false)
    const commit = tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '已验证并提交终态' } }, false)
    mocks.tools = [edit, commit]
    const badArgs = JSON.stringify({ chapterId: 'c', oldText: '不匹配', newText: '修订正文' })
    queue(response('', [call('bad-1', edit.name, badArgs)]), response('', [call('bad-2', edit.name, badArgs)]),
      response('', [call('bad-3', edit.name, badArgs)]), response('', [call('correct', edit.name, '{"chapterId":"c","oldText":"旧正文","newText":"修订正文"}'), call('commit', commit.name)]), response('已完成。'))
    await run('写下一章')
    expect(edit.execute).toHaveBeenCalledTimes(4)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.status).toBe('completed')
    const restrictions = (mocks.runs.get('run')?.usage as { checkpoint: { toolRestrictions: Array<{action: string;inputHash?: string}> } }).checkpoint.toolRestrictions
    expect(restrictions ?? []).toEqual([])
    expect(events().filter(event => event.type === 'tool.result' && event.toolName === edit.name).map(event => event.ok)).toEqual([false, false, false, true])
  })
  it.each(['CONTINUITY_CHECK_LIMIT', 'REVIEW_AUTOMATION_STOPPED', 'REPAIR_NOT_AUTHORIZED', 'REVIEW_REPAIR_RECHECK_REQUIRED'])('keeps a requested review incomplete without aborting independent work after %s', async failureCode => {
    const checking = tool('continuity_validate', async () => ({ outcome: 'failed', failureCode, summary: '自动检查已停止', output: '保留正文，检查未完成。' }))
    const reading = tool('chapter_read', async () => ({ output: '已核对当前正文' }))
    mocks.tools = [checking, reading]
    queue(response('', [call('check', checking.name), call('read', reading.name)]), response('正文保留，检查未完成。'))
    await run('检查当前章节')
    expect(checking.execute).toHaveBeenCalledOnce()
    expect(reading.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', ok: false, failureCode }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
    expect(mocks.runs.get('run')?.usage.checkpoint.toolRestrictions ?? []).toEqual([])
    expect(mocks.runs.get('run')?.errorMessage).toBeNull()
    expect(mocks.runs.get('run')?.status).toBe('completed')
  })
  it('isolates exhausted checks and unauthorized writes while independent reads still execute', async () => {
    mocks.reviewReadiness.mockResolvedValue(readiness('incomplete', 'complete'))
    const checking = tool('continuity_validate', async () => ({ outcome: 'failed', failureCode: 'CONTINUITY_CHECK_LIMIT', summary: '检查次数耗尽', output: '实际检查次数耗尽' }))
    const editing = tool('chapter_edit_range', async () => { throw new DataAccessError(409, 'REPAIR_NOT_AUTHORIZED', '原请求未授权修改已有章') }, false)
    const later = tool('chapter_write', async () => { throw new DataAccessError(403, 'AUTHOR_LOCAL_SCOPE', '该目标没有作者写入授权，未保存。') }, false)
    const reading = tool('chapter_read', async () => ({ output: '合法正文读取' }))
    mocks.tools = [checking, editing, later, reading]
    queue(response('', [call('check', checking.name)]), response('', [call('edit', editing.name, '{"chapterId":"another"}'),
      call('same-target-write', later.name, '{"chapterId":" another "}'), call('independent-read', reading.name)]), response('正文保留，剩余操作受限。'))
    await run('检查当前章节，如有确证问题只作局部修订。')
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(later.execute).toHaveBeenCalledOnce()
    expect(mocks.chapters[0].content).toBe('当前章节正文')
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'same-target-write', ok: false, failureCode: 'AUTHOR_LOCAL_SCOPE' }))
    expect(reading.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'edit', ok: false, failureCode: 'REPAIR_NOT_AUTHORIZED' }))
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
  })
  it('can finish authorized chapter delivery after an optional edit is refused', async () => {
    const before = mocks.chapters[0].content
    let committed = false
    const editing = tool('chapter_edit_range', async () => { throw new DataAccessError(409, 'REPAIR_NOT_AUTHORIZED', '仅有警告，不自动改写') }, false)
    const commit = tool('chapter_bridge_commit', async () => { committed = true; mocks.committedChapter.mockResolvedValue(true); return { output: '正文与终态已核验提交' } }, false)
    mocks.tools = [editing, commit]
    queue(response('', [call('optional-edit', editing.name), call('allowed-commit', commit.name)]), response('正文已保存，警告保留待审。'))
    const { syncNovelMemoryProjection } = await import('../../api/lib/agent/story-memory.js')
    let markProjectionStarted!: () => void, releaseProjection!: () => void
    const projectionStarted = new Promise<void>(resolve => { markProjectionStarted = resolve })
    const projectionGate = new Promise<null>(resolve => { releaseProjection = () => resolve(null) })
    vi.mocked(syncNovelMemoryProjection).mockImplementationOnce(() => { markProjectionStarted(); return projectionGate })
    const running = run('写下一章')
    try {
      await Promise.race([projectionStarted, running])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
      expect(mocks.dispose).toHaveBeenCalledOnce()
    } finally { releaseProjection(); await running }
    expect(committed).toBe(true)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(mocks.chapters[0].content).toBe(before)
    expect(syncNovelMemoryProjection).toHaveBeenCalledWith('user', 'novel', { runId: 'run' })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    const handoffContext = mocks.chat.mock.calls[1][0].messages
    expect(handoffContext).toContainEqual(expect.objectContaining({ role: 'tool', toolCallId: 'allowed-commit', content: expect.stringContaining('正文与终态已核验提交') }))
  })
  it('rejects missing retention report IDs with a recoverable exact-reference instruction', async () => {
    const { chapterBridgeCommitTool } = await import('../../api/lib/agent/tools/story-compiler-tools.js')
    const commit = { ...chapterBridgeCommitTool, execute: vi.fn(async () => ({ output: '已提交' })) }
    const result = await handleToolCall(call('missing-report', commit.name, JSON.stringify({ retainedFindings: [
      { source: 'quality', findingId: 'finding', reason: '保留原事实' },
    ] })), [commit], context(), { emit: mocks.emit }, 'message', 'run')
    expect(result).toMatchObject({ failureCode: 'TOOL_SCHEMA_INVALID', part: { status: 'failed' } })
    expect(result.observation).toContain('source、reportId、findingId、reason')
    expect(result.observation).toContain('chapter_bridge_get')
    expect(result.observation).toContain('不猜编号或删除留置项')
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ failureCode: 'TOOL_SCHEMA_INVALID', invalidFields: ['retainedFindings.0.reportId'] }))
  })
  it('does not pause or zero a run when resume admission loses its state fence', async () => {
    mocks.update.mockRejectedValueOnce(new DataAccessError(409, 'TASK_AUTHORIZATION_RUNTIME_UPGRADE_REQUIRED', '任务状态已变化'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel',
      chapterId: null, mode: 'build', prompt: '原任务', resume: true })
    expect(mocks.update).toHaveBeenCalledOnce()
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.persist).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'task_authorization_runtime_upgrade_required' }))
    expect(events().some(event => event.type === 'run.finished' || event.type === 'run.paused')).toBe(false)
    expect(mocks.dispose).toHaveBeenCalledOnce()
  })

  it.each(['stored', 'previous'] as const)('does not downgrade a durable %s task into the legacy executor even when authorization JSON is absent', async source => {
    const durable = { taskSpec: null, taskRootId: 'durable-root', runtimeProtocolVersion: 1 }
    if (source === 'stored') mocks.update.mockResolvedValueOnce(durable as never)
    else mocks.previous.mockResolvedValueOnce(durable as never)
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, mode: 'build', prompt: '继续' })
      expect(mocks.chat).not.toHaveBeenCalled()
      expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'task_authorization_runtime_upgrade_required' }))
      expect(mocks.update).toHaveBeenCalledOnce()
      const { syncNovelMemoryProjection } = await import('../../api/lib/agent/story-memory.js')
      expect(syncNovelMemoryProjection).not.toHaveBeenCalled()
    } finally { logger.mockRestore() }
  })

  it.each(['stored', 'previous'] as const)('does not rebuild corrupt %s authorization as a default write task', async source => {
    const invalid = { taskSpec: { id: 'root', authorization: { version: 99 } } }
    if (source === 'stored') mocks.update.mockResolvedValueOnce(invalid as never)
    else mocks.previous.mockResolvedValueOnce(invalid as never)
    const write = tool('chapter_write', async () => ({ output: '不应写入' }), false)
    mocks.tools = [write]
    queue(response('', [call('must-not-write', 'chapter_write')]), response())
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, mode: 'build', prompt: '继续' })
      expect(write.execute).not.toHaveBeenCalled()
      expect(mocks.chat).not.toHaveBeenCalled()
      expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'task_authorization_invalid' }))
      const { syncNovelMemoryProjection } = await import('../../api/lib/agent/story-memory.js')
      expect(syncNovelMemoryProjection).not.toHaveBeenCalled()
    } finally { logger.mockRestore() }
  })
  it('terminates a blocked Reader card as failed without suggesting access-control bypass retries', async () => {
    mocks.tools = [tool('web_read', async () => { throw new DataAccessError(422, 'WEB_READ_BLOCKED', '[WEB_READ_BLOCKED] 目标页面要求登录，不得绕过。') })]
    queue(response('读取参考页面。', [call('reader-blocked', 'web_read')]), response('该来源要求登录，未取得正文。'))
    await run('读取公开网页资料')
    const results = events().filter(event => event.type === 'tool.result')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ callId: 'reader-blocked', ok: false, summary: '网站要求验证或限制访问' })
    const nextContext = JSON.stringify(mocks.chat.mock.calls[1][0].messages)
    expect(nextContext).toContain('不得绕过')
    expect(nextContext).not.toContain('可以调整参数重试')
  })
  it('does not finalize a successful run again when its terminal journal flush fails', async () => {
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.dispose.mockRejectedValueOnce(new Error('journal offline'))
    try {
      queue(response('核对完成。'))
      await run()
      expect(events().filter(event => event.type === 'run.finished')).toEqual([
        expect.objectContaining({ status: 'succeeded' }),
      ])
      expect(mocks.update.mock.calls.flatMap(([input]) => input.data.status ? [input.data.status] : [])).toEqual(['running', 'completed'])
      expect(mocks.dispose).toHaveBeenCalledOnce()
    } finally { logger.mockRestore() }
  })
  it('allows a completed continuation without inventing a todo plan at the end', async () => {
    queue(response('第二十二章正文已保存，校验已通过。'))
    await run('请继续完成之前的任务。')
    expect(mocks.chat).toHaveBeenCalledTimes(1)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(events().filter(event => event.type === 'tool.call')).toHaveLength(0)
  })
  it('still follows through on promised work when a continuation has no todo list', async () => {
    queue(response('先读取章节。'), response('', [call('read')]), response('核对完成。'))
    await run('继续')
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(1)
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['{', JSON.stringify({ _contextCompacted: true, originalChars: 4000, arguments: { content: 'excerpt' } })])('returns each invalid argument error then executes corrected current parameters (%s)', async args => {
    queue(...['bad1', 'bad2', 'bad3'].map(id => response('', [call(id, 'chapter_read', args)])), response('', [call('corrected', 'chapter_read', '{"chapterId":"c"}')] ), response('当前章节已读取。'))
    await run()
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(5)
    expect(events().filter(event => event.type === 'tool.result').map(event => event.ok)).toEqual([false, false, false, true])
    expect(events().filter(event => event.type === 'tool.result' && event.argumentRejected)).toHaveLength(3)
    expect(mocks.chat.mock.calls[1][0].toolChoice).toBe('required')
    for (const [request] of mocks.chat.mock.calls.slice(2, 4)) {
      expect(request.toolChoice).not.toBe('required')
      expect(JSON.stringify(request.messages)).toContain('参数仍未通过校验')
    }
    expect(mocks.runs.get('run')?.usage.checkpoint.toolRestrictions ?? []).toEqual([])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('never executes a provider-truncated tool even when its JSON can be repaired', async () => {
    queue(response('', [{ ...call('partial', 'chapter_read', '{"chapterId":"c'), incomplete: true }]), response('', [call('valid')]), response())
    await run()
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(1)
    expect(events().filter(event => event.type === 'tool.result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'partial', ok: false }), expect.objectContaining({ callId: 'valid', ok: true }),
    ]))
  })

  it('restores local tool restrictions without resetting usage or historical handoff counts', async () => {
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default',
      runStartedAt: Date.now() - 1000, activeExecutionMs: 100, stagnantBatches: 0,
      resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500, writeProgress: 1, writeBaseline: 0, readProgress: 0, readBaseline: 0,
      progressSignatures: [], reviewHandoffCount: 1, toolRestrictions: [{action:'continuity_validate',target:'c',code:'CONTINUITY_CHECK_LIMIT',reason:'原任务检查次数耗尽'}] }
    mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 2, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint } })
    const checking = tool('continuity_validate', async () => ({ output: '按当前正文保存完整报告，旧次数限制只作历史。', reviewCompleted: true }))
    const reading = tool('chapter_read', async () => ({ output: '正文保留' }))
    mocks.tools = [checking,reading]
    queue(response('', [call('blocked', checking.name, '{"chapterId":"c"}'), call('read', reading.name)]), response('保留当前进度。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
    expect(checking.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'blocked', ok: true }))
    expect(reading.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 140, checkpoint: { reviewHandoffCount: 1, toolRestrictions: checkpoint.toolRestrictions } })
  })
  it('stages a plan across duplicate ordinals and repeated completion claims until one full replacement', async () => {
    const save = vi.fn(async (_ctx?: ToolContext, _args?: unknown) => ({ output: '已保存整份计划' }))
    mocks.tools = [tool('plan_read', async ctx => {
      ctx!.planReplacementReads!.set('p', { hash: 'base', end: 3, total: 3 })
      return { output: '读取原稿' }
    }), tool('plan_save', save, false)]
    mocks.openAITools.mockReturnValueOnce([{ type: 'function', function: { name: 'plan_save', description: '计划', parameters: { type: 'object' } } }])
    const part = (id: string, index: number) => response('', [call(id, 'plan_save', JSON.stringify({
      planId: 'p', title: '计划', content: '小节' + index, writeBatchId: 'replace:plan:' + index, writeBatchFinal: index === 3,
    }))])
    queue(response('', [call('read', 'plan_read', '{"planId":"p"}')]), part('one', 1), part('duplicate', 1),
      response('已保存。'), response('已保存。'), response('已保存。'), part('two', 2), part('three', 3), response('整份计划已保存。'))
    await run('将已有计划整体替换，原子交付')
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][1]).toMatchObject({ planId: 'p', content: '小节1\n\n小节2\n\n小节3' })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(JSON.stringify(mocks.chat.mock.calls[6][0].messages)).toContain('replace:plan:2')
  })
  it('isolates a length-limited 8192-token plan and todo batch and saves only the next complete section', async () => {
    const save = vi.fn(async () => ({ output: '首节已保存' }))
    const todo = vi.fn(async () => ({ output: '清单已更新' }))
    mocks.tools = [tool('plan_save', save, false), tool('todo_write', todo, false)]
    const cut = response('', ['plan_save', 'todo_write'].map((name, index) => ({
      ...call('partial-' + index, name, '{"content":"未完成的长计划'), incomplete: true,
    })))
    cut.finishReason = 'length'
    cut.usage = { ...cut.usage, completionTokens: 8192, totalTokens: cut.usage.promptTokens + 8192 }
    queue(cut, response('', [call('complete-only', 'plan_save')]), response('首节已保存。'))
    await run('制定计划')
    expect(save).toHaveBeenCalledOnce()
    expect(todo).not.toHaveBeenCalled()
    const next = JSON.stringify(mocks.chat.mock.calls[1][0].messages)
    expect(next).toContain('暂停同轮待办和其他工具调用')
    expect(next).toContain('非空稿件的整份替换必须一次完整、原子写入')
    expect(next).toContain('本轮未更新清单')
    expect(events().filter(event => event.type === 'tool.result')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'partial-0', ok: false }),
      expect.objectContaining({ callId: 'partial-1', ok: false }),
      expect.objectContaining({ callId: 'complete-only', ok: true }),
    ]))
  })
  it('continues after changing premature closing answers and saves only the regenerated outline', async () => {
    const save = vi.fn(async () => ({ output: '已保存细纲' }))
    mocks.tools = [tool('plan_save', save, false)]
    mocks.openAITools.mockReturnValueOnce([{ type: 'function', function: { name: 'plan_save', description: '计划', parameters: { type: 'object' } } }])
    queue(response('', [{ ...call('cut', 'plan_save', '{"content":"不完整'), incomplete: true }]),
      response('参数不完整，细纲尚未保存。请再告诉我。'), response('我会重新按小节整理。'), response('先保存第一节。'),
      response('', [call('fixed', 'plan_save', '{"content":"完整细纲"}')]), response('细纲已保存。'))
    await run('制定并保存细纲')
    expect(mocks.chat.mock.calls[1][0].toolChoice).toBe('required')
    expect(JSON.stringify(mocks.chat.mock.calls[2][0].messages)).toContain('重新生成完整参数')
    expect(JSON.stringify(events().filter(event => event.type === 'text.final' || event.type === 'text.delta'))).not.toContain('请再告诉我')
    expect(save).toHaveBeenCalledTimes(1)
    expect(events().filter(event => event.type === 'tool.result')).toMatchObject([
      { callId: 'cut', ok: false }, { callId: 'fixed', ok: true },
    ])
  })
  it.each([true, false])('retains a rejected draft across truncated prose and checks its settlement (%s)', async settled => {
    const save = vi.fn(async () => ({ output: '首节已保存' }))
    mocks.tools = [tool('plan_save', save, false)]
    mocks.openAITools.mockReturnValueOnce([{ type: 'function', function: { name: 'plan_save', description: '计划', parameters: { type: 'object' } } }])
    queue(response('', [{ ...call('cut', 'plan_save', '{"content":"不完整'), incomplete: true }]))
    const partial = { ...response('截断的半句话'), finishReason: 'length' as const }
    if (settled) queue(partial)
    else mocks.chat.mockImplementationOnce(async () => partial)
    queue(response('已保存。'), response('', [call('saved', 'plan_save', '{"content":"完整小节"}')]), response('小节已保存。'))
    await run('保存本段。')
    expect(save).toHaveBeenCalledTimes(settled ? 1 : 0)
    expect(mocks.chat).toHaveBeenCalledTimes(settled ? 5 : 2)
    if (settled) expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    else expect(mocks.runs.get('run')?.errorMessage).toContain('尚未确认')
  })

  it('guides a truncated plan into bounded section saves without executing the partial payload', async () => {
    const save = vi.fn(async () => ({ output: '已保存计划' }))
    mocks.tools = [tool('plan_save', save, false)]
    queue(response('', [{ ...call('partial-plan', 'plan_save', '{"content":"未完整'), incomplete: true }]), response('', [call('whole-section', 'plan_save')]), response('已保存。'))
    await run('制定计划')
    expect(save).toHaveBeenCalledTimes(1)
    const next = JSON.stringify(mocks.chat.mock.calls[1][0].messages)
    expect(next).toContain('mode=append')
    expect(next).toContain('expectedContentHash')
    expect(events().filter(event => event.type === 'tool.result')).toEqual(expect.arrayContaining([expect.objectContaining({ callId: 'partial-plan', ok: false })]))
  })
  it('recovers a truncated range proposal with field-specific guidance and never executes the partial input', async () => {
    const edit = vi.fn(async () => ({ output: '已保存片段' }))
    mocks.tools = [tool('chapter_edit_range', edit, false)]
    queue(response('', [{ ...call('partial-range', 'chapter_edit_range', '{"oldText":"旧段","newText":"截断'), incomplete: true }]),
      response('', [call('full-range', 'chapter_edit_range', '{"oldText":"旧段","newText":"完整新版"}')]), response('已修订。'))
    await run('只把旧段修改为完整新版。')
    expect(edit).toHaveBeenCalledOnce()
    expect(JSON.stringify(mocks.chat.mock.calls[1][0].messages)).toContain('使用最短且唯一的连续原文作为 oldText')
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'partial-range', ok: false,
      failureCode: 'TOOL_ARGUMENTS_INCOMPLETE' }))
  })
  it.each(['plan_save', 'chapter_write', 'chapter_append'])('switches strategy after equal %s cutoffs and never applies a fragment', async name => {
    let manuscript = '已保存的完整原稿。'
    const write = tool(name, async (_ctx, args) => {
      const { content } = args as { content: string }
      manuscript = name === 'chapter_append' ? manuscript + content : content
      return { output: '写入' }
    }, false)
    const read = tool(name === 'plan_save' ? 'plan_read' : 'chapter_read', async () => ({ output: manuscript }))
    mocks.tools = [write, read]
    mocks.openAITools.mockReturnValueOnce(mocks.tools.map(item => ({ type: 'function', function: { name: item.name, description: item.name, parameters: { type: 'object' } } })))
    const cutoff = (id: string) => response('', [{ ...call(id, name, '{"content":"' + '段'.repeat(2000)), incomplete: true }])
    queue(cutoff('one'), response('', [call('read', read.name)]), cutoff('two'), cutoff('three'), cutoff('four'), response('', [call('verify', read.name)]), response('', [call('done', name, '{"content":"改定的完整原稿。"}')]), response('已保存。'))
    await run('保存本段。')
    expect(write.execute).toHaveBeenCalledOnce()
    expect(manuscript).toBe((name === 'chapter_append' ? '已保存的完整原稿。' : '') + '改定的完整原稿。')
    expect(mocks.chat).toHaveBeenCalledTimes(8)
    expect(JSON.stringify(mocks.chat.mock.calls[5][0].messages)).toContain('一个完整句子')
    expect(JSON.stringify(mocks.chat.mock.calls[6][0].messages)).toContain('原稿')
    const first = JSON.stringify(mocks.chat.mock.calls[1][0].messages)
    expect(first).toContain('500字符')
    expect(first).toContain('非空稿件的整份替换必须一次完整、原子写入')
    expect(JSON.stringify(mocks.chat.mock.calls[3][0].messages)).toContain('125字符')
    expect(events().filter(e => e.type === 'tool.result' && e.failureCode === 'TOOL_ARGUMENTS_INCOMPLETE')).toHaveLength(4)
    expect(events().some(e => e.type === 'run.paused')).toBe(false)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['chapter_write', 'chapter_append', 'plan_save'])('keeps a shrinking %s request alive even when progress is gradual', async name => {
    const save = vi.fn(async () => ({ output: '已完整保存' }))
    mocks.tools = [tool(name, save, false)]
    const partials = [2000, 1850, 1700, 1600, 1530].map(size =>
      response('', [{ ...call('cut-' + size, name, '{"content":"' + '字'.repeat(size)), incomplete: true }]))
    queue(...partials, response('', [call('saved', name, '{"content":"仅本段"}')]), response('已保存。'))
    await run('保存本段。')
    expect(save).toHaveBeenCalledOnce()
    expect(events().some(event => event.type === 'run.paused')).toBe(false)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['plan_save', 'chapter_append'])('automatically finishes %s when shorter sections still hit the output limit three times', async name => {
    const paragraphs = ['原先已保存的一段。']
    const append = tool(name, async (_ctx, value) => {
      paragraphs.push((value as { content: string }).content)
      return { output: '本段已保存' }
    }, false)
    mocks.tools = [append]
    const cutoff = (id: string, chars: number) => response('', [
      { ...call(id, name, '{"content":"' + '段'.repeat(chars)), incomplete: true },
    ])
    const section = (id: string, content: string) => response('', [call(id, name, JSON.stringify(
      name === 'plan_save' ? { planId: 'p', mode: 'append', content } : { chapterId: 'c', content }))])
    queue(...Array.from({ length: 9 }, (_, index) => cutoff('same-' + index, 2000)), cutoff('shorter', 1200), cutoff('shortest', 700),
      section('one', '第一段。'), section('two', '第二段。'), response('两段已保存。'))
    await run('追加这两个段落。')
    expect(paragraphs).toEqual(['原先已保存的一段。', '第一段。', '第二段。'])
    expect(events().some(event => event.type === 'run.paused')).toBe(false)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each([false, true])('re-enters an exhausted saved write window only with a verified author Continue: %s', async author => {
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 3, resumeCount: 0, compactionCount: 0, maxTurns: 50, tokenBudget: 16000,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [], writeCutoffs: { plan: 3, chapter: 0 } }
    const prompt = '追加一节计划。', taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    mocks.currentOriginal = { prompt, taskSpec }
    const at = new Date(checkpoint.runStartedAt + 10)
    const paused: AgentStreamEvent = { type: 'run.paused', runId: 'run', reason: 'model_stalled', seq: 1, ts: at.toISOString() }
    mocks.runEvents.push({ id: 'write-stop', runId: 'run', seq: 1, type: paused.type, payload: paused, createdAt: at })
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 4, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 100, completionTokens: 5, totalTokens: 105, checkpoint } })
    const save = tool('plan_save', async () => ({ output: '本节已保存' }), false)
    mocks.tools = [save]
    queue(response('', [call('saved', save.name)]), response('本节已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c',
      mode: 'build', prompt, resume: true, ...(author ? { authorContinue: { eventId: 'write-stop', afterSeq: 1 } } : {}) })
    expect(save.execute).toHaveBeenCalledTimes(author ? 1 : 0)
    expect(mocks.chat).toHaveBeenCalledTimes(author ? 2 : 0)
    expect(events().at(-1)?.type).toBe(author ? 'run.finished' : 'run.paused')
  })
  it.each(['plan_save', 'chapter_append'])('resets only after a complete %s section is actually saved and appends each section once', async name => {
    const paragraphs = ['原先已保存的一段。']
    const append = tool(name, async (_ctx, value) => {
      paragraphs.push((value as {content: string}).content)
      return { output: '本段已保存' }
    }, false)
    mocks.tools = [append]
    const cutoff = (id: string) => response('', [{ ...call(id, name, '{"content":"未完成'), incomplete: true }])
    const section = (id: string, content: string) => response('', [call(id, name, JSON.stringify(
      name === 'plan_save' ? { planId: 'p', mode: 'append', content } : { chapterId: 'c', content }))])
    queue(cutoff('a'), cutoff('b'), section('one', '第一组完整段落。'), cutoff('c'), section('two', '第二组完整段落。'), response('已保存。'))
    await run('追加这两个小节。')
    expect(paragraphs).toEqual(['原先已保存的一段。', '第一组完整段落。', '第二组完整段落。'])
    expect(append.execute).toHaveBeenCalledTimes(2)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('rejects duplicate calls before any running event/card, retaining one complete call/result pair', async () => {
    queue(response('', [call('a')]), response('', [call('b')]), response())
    await run()
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(1)
    expect(events().filter(event => event.type === 'tool.call').map(event => event.callId)).toEqual(['a'])
    expect(events().filter(event => event.type === 'tool.result').map(event => event.callId)).toEqual(['a'])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('does not replay an unclassified validator exception with an unknown external outcome', async () => {
    let count = 0
    mocks.tools = [tool('continuity_validate', async () => {
      count++
      if (count === 1) throw new Error('temporary failure')
      return count === 2 ? { output: '修订至 r2', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '章', before: '旧', after: '新', appliedDirectly: true, revision: 2 } } : { output: 'r2 已通过' }
    }, false)]
    queue(response('', ['a', 'b', 'c', 'd'].map(id => call(id, 'continuity_validate'))), response())
    await run()
    expect(count).toBe(1)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.deferred' && event.callId !== 'a')).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'b', execution: 'not_dispatched' }), expect.objectContaining({ callId: 'c', execution: 'not_dispatched' }), expect.objectContaining({ callId: 'd', execution: 'not_dispatched' }),
    ]))
    expect((mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews: Array<{ callId: string }> } }).checkpoint.pendingReviews).toEqual([expect.objectContaining({ callId: 'a' })])
  })

  it('invalidates continuity after an explicitly authorized quality revision changes persisted text, then commits', async () => {
    let revision = 1, checkedRevision = 0, committed = false
    mocks.tools = [
      tool('continuity_validate', async () => { checkedRevision = revision; return { output: `r${revision}通过` } }, false),
      tool('quality_revision_apply', async () => {
        await (await import('../../api/lib/agent/original-request.js')).assertOriginalRepairAuthority(
          mocks.db as never, { userId: 'user', novelId: 'novel', runId: 'run' })
        const before = mocks.chapters[0].content
        revision++
        mocks.chapters[0].content = '已修订正文'
        mocks.chapters[0].revision = revision
        return { output: '质量修订完成', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '第一章',
          before, after: mocks.chapters[0].content, appliedDirectly: true, revision },
          snapshot: { target: 'chapter', targetId: 'c', field: 'content', previousValue: before } }
      }, false),
      tool('chapter_bridge_commit', async () => {
        committed = checkedRevision === revision
        return committed ? { output: '已提交' } : { outcome: 'failed', output: '旧版本不能提交' }
      }, false),
    ]
    queue(response('', [call('first', 'continuity_validate')]), response('', [call('quality', 'quality_revision_apply')]),
      response('', [call('verify', 'continuity_validate')]), response('', [call('commit', 'chapter_bridge_commit')]), response())
    await run('完成本章质量检查，修复质量问题并提交章节终态')
    expect(mocks.chapters[0].content).toBe('已修订正文')
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(2)
    expect(committed).toBe(true)
    expect(events().filter(event => event.type === 'tool.result' && !event.ok)).toHaveLength(0)
  })

  it('preserves the persisted body when the author requests only quality checks', async () => {
    const before = mocks.chapters[0].content
    mocks.tools = [tool('quality_analyze', async () => ({ output: '检查完成，正文保留。', display: {
      kind: 'qualityReport', reportId: 'readonly-quality', chapterId: 'c', chapterRevision: 1,
      status: 'passed', repairRound: 0, findings: [],
    } }))]
    queue(response('', [call('readonly-quality', 'quality_analyze')]), response('质量检查完成。'))
    await run('只检查当前章节质量，不要改写正文。')
    expect(mocks.chapters[0].content).toBe(before)
    expect(mocks.chapters[0].revision).toBe(1)
    expect(events().filter(event => event.type === 'tool.result')).toEqual([
      expect.objectContaining({ ok: true, display: expect.objectContaining({ repairRound: 0 }) }),
    ])
  })

  it('typed continue restores pending todos and never reports success on repeated empty steps', async () => {
    admitCurrentOriginal('检查当前章节并完成整改。')
    mocks.todos.mockResolvedValue([{ content: '完成第七章整改', status: 'pending' }])
    queue(...Array.from({ length: 5 }, () => response('现在写入正文。')))
    await run('请继续完成之前的任务。')
    expect(mocks.todos).toHaveBeenCalledWith('session', ['run'])
    expect(mocks.chat).toHaveBeenCalledTimes(6)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.tools[0].execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(50)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })

  it('continues three settled malformed tool frames through a real native step without a correction count', async () => {
    mocks.modelRuntime.mockResolvedValue({ tier: 'speed', provider: 'fixture', modelName: 'fixture-main', reasoningEffort: 'high',
      thinkingEnabled: true, multiplierBps: 10000, contextWindowTokens: 128000 })
    const malformed = { ...response(''), finishReason: 'tool_calls' as const }
    queue(malformed, { ...malformed }, { ...malformed }, response('', [call('actual-native-after-format')]), response('当前实际步骤已执行。'))
    await run()
    expect(mocks.chat).toHaveBeenCalledTimes(5)
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'tool.result')).toEqual([expect.objectContaining({ callId: 'actual-native-after-format', ok: true })])
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', usage: { totalTokens: 50 } })
    for (const [input] of mocks.chat.mock.calls) expect(input).toMatchObject({ reasoningEffort: 'high', thinkingEnabled: true })
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
  })
  it('persists successful and unresolved child calls on the parent without executing the pending proposal', async () => {
    const { subAgentRunTool } = await import('../../api/lib/agent/tools/subagent-tools.js')
    const read = tool('chapter_read', async () => ({ output: '天色已暗。' }))
    mocks.tools = [subAgentRunTool, read]
    mocks.approval.mockResolvedValue({ approved: true, alwaysAllow: false, timedOut: false })
    mocks.chat.mockImplementationOnce(async () => response('', [call('assign', 'subagent_run', '{"subagentId":"reader","task":"核对两个位置"}')]))
      .mockImplementationOnce(async () => response('', [call('read-before', 'chapter_read', '{"offset":0}')]))
      .mockImplementationOnce(async () => {
        Object.assign(beginTextRequest('held-child-proposal').record, { status: 'unknown', billingKnown: false })
        return response('', [call('read-held', 'chapter_read', '{"offset":120}')])
      })
    await run('请交给审阅子 Agent 核对两处描写。')
    expect(read.execute).toHaveBeenCalledTimes(1)
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    const parts = (mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>)
      .flatMap(([entry]) => entry.create?.parts ?? [])
    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-call', callId: 'assign', status: 'failed' }))
    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-call', callId: 'read-before', subagentCallId: 'assign', status: 'success' }))
    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-call', callId: 'read-held',
      subagentCallId: 'assign', status: 'failed', preExecutionFailure: true, args: { offset: 120 } }))
  })
  it('preserves a valid proposal on pending settlement without invoking it, disclosing hidden calls or retrying', async () => {
    mocks.tools = [tool('chapter_read', async () => ({ output: '不得执行' }))]
    mocks.chat.mockImplementationOnce(async () => {
      Object.assign(beginTextRequest('unsettled-proposal').record, { status: 'unknown', billingKnown: false })
      return response('', [call('read-evidence', 'chapter_read', '{"limit":150}'),
        call('private-proposal', 'unknown_hidden', '{"secret":"must-not-publish"}')])
    })
    await run()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.tools[0].execute).not.toHaveBeenCalled()
    const parts = (mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>)
      .flatMap(([entry]) => entry.create?.parts ?? [])
    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-call', callId: 'read-evidence',
      status: 'failed', preExecutionFailure: true, args: { limit: 150 } }))
    expect(JSON.stringify(parts)).not.toContain('must-not-publish')
    expect(mocks.runs.get('run')?.errorMessage).toContain('尚未确认')
  })
  it.each(['unknown', 'pending-settlement'] as const)('does not correct malformed native protocol with an unresolved original %s receipt', async kind => {
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      const malformed = { ...response(''), finishReason: 'tool_calls' as const }
      recordTextRequestFailure(malformed, { usageId: kind, status: 'unknown', billingKnown: false },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return malformed
    })
    await run()
    expect(mocks.chat).toHaveBeenCalledOnce(); expect(mocks.tools[0].execute).not.toHaveBeenCalled()
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(mocks.runs.get('run')).toMatchObject({ status: 'failed', usage: { totalTokens: 10 } })
    expect(mocks.runs.get('run')?.errorMessage).toContain('尚未确认')
  })
  it('does not recover withdrawn tool-protocol prose when persisting the rejection fails', async () => {
    const withdrawn = '这段中间文本已经撤回。'
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      const malformed = { ...response('<activity-title>交付结论</activity-title>\n' + withdrawn), finishReason: 'tool_calls' as const }
      input.onChunk?.({ type: 'text-delta', delta: malformed.content })
      recordTextRequestFailure(malformed, { usageId: 'settled-malformed', status: 'terminal', billingKnown: true },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      for (let attempt = 0; attempt < 3; attempt++) mocks.persist.mockRejectedValueOnce(new Error('fixture journal write unavailable'))
      return malformed
    })
    await run('检查当前章节', undefined, true)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().filter(event => event.type === 'text.final').at(-1)).toMatchObject({ text: '' })
    const saved = (mocks.persist.mock.calls as unknown as Array<[{ create?: { role?: string; parts?: AgentMessagePart[] } }]>)
      .flatMap(([entry]) => entry.create?.role === 'assistant' ? entry.create.parts ?? [] : [])
    expect(saved).not.toContainEqual({ type: 'text', text: withdrawn })
  })
  it('continues settled empty responses through an actual native tool without replaying their reasoning', async () => {
    const empty = { ...response(''), reasoning: '无效思考'.repeat(1000), finishReason: 'stop' as const }
    queue(empty, response('', [call('after-settled-empty')]), response('实际当前章节已读取，检查完成。'))
    await run()
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(mocks.chat.mock.calls.map(([input]) => input.maxOutputTokens)).toEqual([8192, 8192, 8192])
    for (const [input] of mocks.chat.mock.calls.slice(1)) expect(JSON.stringify(input.messages)).not.toContain('无效思考')
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'after-settled-empty', ok: true }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', currentTurn: 3, usage: { totalTokens: 30 } })
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
  })

  it.each([['检查当前章节', 16384], ['写第二十七章细纲', 32768], ['查看第26章', 4096]] as const)(
    'bounds consecutive empty cutoffs without available tools for %s', async (prompt, ceiling) => {
      mocks.openAITools.mockReturnValueOnce([])
      mocks.modelRuntime.mockResolvedValue({ tier: 'speed', provider: 'deepseek_YunShu', modelName: 'deepseek-flash',
        baseUrl: 'https://yunshu.chevolink.com/v1', apiKey: 'fixture-only', reasoningEffort: 'high', thinkingEnabled: true,
        multiplierBps: 10000, contextWindowTokens: 258000 })
      const empty = { ...response(''), reasoning: 'Synthetic unfinished reasoning.', finishReason: 'length' as const }
      queue(empty, { ...empty }, response('', [call('must-not-run')]))
      await run(prompt)
      expect(mocks.chat.mock.calls.map(([input]) => input.maxOutputTokens)).toEqual([ceiling, ceiling])
      expect(mocks.tools[0].execute).not.toHaveBeenCalled()
      expect(mocks.runs.get('run')?.status).toBe('failed')
    })
  it('uses the available native tool after repeated settled reasoning cutoffs', async () => {
    mocks.openAITools.mockReturnValueOnce([{ type: 'function', function: { name: 'chapter_read', description: '读取章节', parameters: { type: 'object' } } }])
    const empty = { ...response(''), reasoning: '未生成有效内容', finishReason: 'length' as const }
    queue(...Array.from({ length: 7 }, () => ({ ...empty })), response('', [call('actually-read')]), response('检查已完成。'))
    await run()
    expect(mocks.chat).toHaveBeenCalledTimes(9)
    expect(mocks.chat.mock.calls[7][0].toolChoice).toBe('required')
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    expect(new Set(mocks.chat.mock.calls.slice(1, 4).map(([input]) => input.messages.at(-1)?.content)).size).toBe(3)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it.each([undefined, 16000])('recovers the actual thinking-only ceiling with a viable output allowance, declared capacity=%s', async maxOutputTokens => {
    const runtime = { tier: 'speed', provider: 'deepseek', modelName: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'fixture-only',
      reasoningEffort: 'high', thinkingEnabled: true, multiplierBps: 10000, contextWindowTokens: 128000,
      ...(maxOutputTokens ? { maxOutputTokens } : {}) }
    const before = structuredClone(runtime)
    mocks.modelRuntime.mockResolvedValue(runtime)
    const empty = { ...response('', [], 8192), reasoning: 'Synthetic unfinished reasoning.', finishReason: 'length' as const }
    queue(empty)
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      if ((input.maxOutputTokens ?? 8192) <= 8192) {
        recordTextRequestFailure(empty, { usageId: 'settled-second-empty', status: 'terminal', billingKnown: true },
          JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
        return empty
      }
      return response('', [call('actual-after-truncation')])
    })
    queue(response('检查已完成。'))
    await run('概括当前章节的事件')
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(mocks.chat.mock.calls.map(([input]) => input.maxOutputTokens)).toEqual([8192, maxOutputTokens ?? 16384, maxOutputTokens ?? 16384])
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    for (const [input] of mocks.chat.mock.calls) {
      expect(input).toMatchObject({ model: 'deepseek-flash', provider: 'deepseek', reasoningEffort: 'high', thinkingEnabled: true,
        usageLog: { modelTier: 'speed', multiplierBps: 10000 } })
      expect(input).not.toHaveProperty('boundedReview')
    }
    expect(runtime).toEqual(before)
    expect(JSON.stringify(mocks.chat.mock.calls[1][0].messages)).not.toContain(empty.reasoning)
  })

  it.each([undefined, 8192, 16384])('stops a second empty truncation before another paid request, ceiling=%s', async maxOutputTokens => {
    mocks.openAITools.mockReturnValueOnce([])
    mocks.modelRuntime.mockResolvedValue({ tier: 'speed', provider: 'deepseek', modelName: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com/v1', apiKey: 'fixture-only', reasoningEffort: 'high', thinkingEnabled: true,
      multiplierBps: 10000, contextWindowTokens: 128000, maxOutputTokens })
    const empty = { ...response(''), reasoning: 'Synthetic unfinished reasoning.', finishReason: 'length' as const }
    queue(empty, { ...empty }, response('', [call('must-not-run')]))
    await run('概括当前章节的事件')
    expect(mocks.chat.mock.calls.map(([input]) => input.maxOutputTokens)).toEqual([8192, maxOutputTokens ?? 16384])
    expect(mocks.tools[0].execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'failed', currentTurn: 2, usage: { totalTokens: 20 } })
    expect(String(mocks.runs.get('run')?.errorMessage)).toContain('停止自动重试')
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    for (const [input] of mocks.chat.mock.calls) {
      expect(input).toMatchObject({ provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high', thinkingEnabled: true,
        usageLog: { modelTier: 'speed', multiplierBps: 10000 } })
      expect(input).not.toHaveProperty('boundedReview')
      expect(JSON.stringify(input.messages)).not.toContain(empty.reasoning)
    }
  })

  it('requires the original settled proof again after earlier truncation recoveries', async () => {
    const empty = { ...response(''), reasoning: 'Synthetic unfinished reasoning.', finishReason: 'length' as const }
    queue(empty)
    mocks.chat.mockImplementationOnce(async () => ({ ...empty }))
    await run()
    expect(mocks.chat.mock.calls.map(([input]) => input.maxOutputTokens)).toEqual([8192, 16384])
    expect(mocks.tools[0].execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'failed', currentTurn: 2 })
    expect(String(mocks.runs.get('run')?.errorMessage)).toContain('尚未确认')
  })

  it.each(['unknown', 'pending-settlement'] as const)('does not retry thinking-only length without the original known billing proof: %s', async kind => {
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      const empty = { ...response(''), reasoning: 'Synthetic unfinished reasoning.', finishReason: 'length' as const }
      if (kind === 'pending-settlement') recordTextRequestFailure(empty,
        { usageId: 'pending-original', status: 'unknown', billingKnown: false }, JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return empty
    })
    await run()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.tools[0].execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'failed', currentTurn: 1 })
    expect(String(mocks.runs.get('run')?.errorMessage)).toContain('尚未确认')
  })

  it.each(['internal', 'provider'] as const)('publishes a single persisted server explanation before the ordinary %s failure closes the stream', async kind => {
    mocks.chat.mockRejectedValueOnce(kind === 'provider'
      ? new DataAccessError(502, 'AI_PROVIDER_TRANSPORT', '模型连接中断，原调用结果未确认。')
      : new Error('synthetic private implementation detail'))
    await run('检查当前章节', undefined, kind === 'internal')
    const reason = String(mocks.runs.get('run')?.errorMessage)
    expect(reason).toContain(kind === 'provider' ? '模型连接中断，原调用结果未确认。' : '任务执行遇到内部异常')
    expect(reason).not.toContain('private implementation')
    expect(events().slice(-2)).toEqual([
      { type: 'error', code: 'run_failed', message: reason, recoverable: false },
      expect.objectContaining({ type: 'run.finished', status: 'failed' }),
    ])
    expect(mocks.persist.mock.calls.some(([arg]) => (JSON.stringify(arg.data?.parts) ?? '').includes(reason))).toBe(false)
    expect(events().filter(event => event.type === 'text.final' && event.text === reason)).toHaveLength(0)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.dispose).toHaveBeenCalledOnce()
  })

  it('does not publish a failure explanation or retry finalization when the failed transaction is unconfirmed', async () => {
    const original = mocks.update.getMockImplementation()!
    mocks.update.mockImplementation(async input => {
      if (input.data.status === 'failed') throw new Error('synthetic unconfirmed failure commit')
      return original(input)
    })
    queue(response(''), response(''))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节' })
    expect(events().filter(event => event.type === 'run.finished' || event.type === 'run.paused')).toHaveLength(0)
    expect(events().filter(event => event.type === 'text.final' && event.text.includes('任务未完成'))).toHaveLength(0)
    expect(events().at(-1)).toMatchObject({ type: 'error', code: 'run_status_unconfirmed' })
    expect(mocks.update.mock.calls.filter(([input]) => input.data.status === 'failed')).toHaveLength(1)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(mocks.dispose).toHaveBeenCalledOnce()
  })

  it('recovers an empty response through real tools and preserves explicit user-facing refusal', async () => {
    queue(response(''), response('', [call('actual')]), response('无法完成该要求，请调整范围。'))
    await run()
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(1)
    expect(mocks.chat).toHaveBeenCalledTimes(3)
  })

  it('bounds unchanged memory source failures instead of exhausting the task budget', async () => {
    mocks.tools = [tool('memory_save', async () => { throw new DataAccessError(409, 'MEMORY_SOURCE_REQUIRED', '来源版本不匹配') }, false)]
    queue(...['one', 'two', 'three'].map(id => response('', [call(id, 'memory_save')])), response('来源仍未核实。'))
    await run()
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(3)
    expect(events().filter(e => e.type === 'tool.result').every(e => e.type === 'tool.result' && e.summary === '记忆来源需要重新核对')).toBe(true)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: '来源仍未核实。' }))
    expect(mocks.chapters[0].content).toBe('当前章节正文')
    expect(events().filter(event => event.type === 'tool.result' && !event.ok)).toHaveLength(3)
  })

  it('resets consecutive no-progress reminders after actual advancement, supporting more than four milestones', async () => {
    admitCurrentOriginal('核对各章的人物与情节证据。')
    mocks.todos.mockResolvedValue([{ content: '整改全书', status: 'pending' }])
    mocks.tools.push(tool('todo_write', async () => ({ output: '已完成', display: { kind: 'todoList', items: [{ content: '整改全书', status: 'completed' }] } }), false))
    let chapter = 0
    mocks.tools[0] = tool('chapter_read', async () => ({ output: `第${++chapter}章的不同正文证据` }))
    for (let index = 0; index < 7; index++) queue(response('先读取章节。'), response('', [call(`r${index}`, 'chapter_read', JSON.stringify({ chapter: index }))]))
    queue(response('', [call('done', 'todo_write')]), response())
    await run('继续')
    expect(mocks.chat).toHaveBeenCalledTimes(16)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('keeps unfinished no-tool work truthful and stops at the actual fixture budget rather than an internal token value', async () => {
    admitCurrentOriginal('检查当前章节并完成整改。')
    mocks.todos.mockResolvedValue([{ content: '整改', status: 'pending' }])
    queue(...Array.from({ length: 5 }, () => response('现在写入正文。', [], 600)))
    await run('继续', 500)
    expect(mocks.chat).toHaveBeenCalledTimes(6)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(events().at(-1)).toMatchObject({ usage: { totalTokens: 3000 } })
  })

  it('a genuinely new request does not inherit unfinished work', async () => {
    mocks.todos.mockResolvedValue([{ content: '无关旧任务', status: 'pending' }])
    queue(response('这是当前章节的摘要。'))
    await run('总结当前章节')
    expect(mocks.todos).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('inherits the original goal on a typed continuation and persists it on the new run', async () => {
    const taskSpec = buildTaskSpec({ runId: 'original', novelId: 'novel', chapterId: null, prompt: '整改前七章的人物动机' })
    const previous = { id: 'original', taskSpec, usage: { promptTokens: 100, completionTokens: 0, totalTokens: 100 },
      status: 'paused', currentTurn: 1, startedAt: new Date() }
    mocks.sourcePrompt = '整改前七章的人物动机'
    mocks.previous.mockResolvedValue(previous as never)
    mocks.priorRuns.mockResolvedValue([previous])
    mocks.todos.mockResolvedValue([{ content: '整改前七章', status: 'completed' }])
    queue(response())
    await run('请继续完成之前的任务。')
    expect(mocks.update.mock.calls).toContainEqual([expect.objectContaining({ where: { id: 'run' },
      data: expect.objectContaining({ taskSpec: { ...taskSpec, runId: 'run' },
        usage: expect.objectContaining({ checkpoint: expect.objectContaining({ inheritedTokens: 100, inheritedTurns: 1 }) }) }) })])
    expect(mocks.priorRuns).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      sessionId: 'session', userId: 'user', novelId: 'novel', taskSpec: { path: ['id'], equals: taskSpec.id },
    }) }))
  })

  it('passes the admission-frozen scope to model tool presentation without using the editor anchor', async () => {
    queue(...Array.from({ length: 5 }, () => response('仍未写完，请核对任务。')))
    await run('写下一章')
    expect(mocks.openAITools).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ writing: expect.objectContaining({
      kind: 'bounded', targets: [{ orderIndex: 20, chapterId: null }],
    }) }), undefined)
  })

  it('returns specific failed feedback for chapter position mismatch without certifying completion', async () => {
    const admitted = tool('chapter_create', async () => { throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '章节位置不在原任务中') }, false)
    const result = await handleToolCall(call('mismatch', admitted.name), [admitted], context(), { emit: mocks.emit }, 'message', 'run')
    expect(result).toMatchObject({ recoveryCode: 'AUTHOR_CHAPTER_SCOPE', part: { status: 'failed', summary: '章节目标或位置与原请求不符' } })
    expect(result.observation).toContain('不表示任务已结束')
    expect(result.observation).toContain('现有授权范围内')
  })

  it('does not suggest the old editor chapter for a rejected chapter_create input', async () => {
    const admitted = { ...tool('chapter_create', async () => ({ output: 'must not execute' }), false), parameters: z.object({ title: z.string().min(1) }) }
    const result = await handleToolCall(call('invalid-create', admitted.name), [admitted], { ...context(), chapterId: 'old-editor-chapter' }, { emit: mocks.emit }, 'message', 'run')
    expect(result).toMatchObject({ part: { status: 'failed', summary: '参数校验失败' } })
    expect(result.observation).toContain('本次调用完全没有执行')
    expect(result.observation).not.toContain('old-editor-chapter')
    expect(result.observation).not.toContain('当前正在编辑')
    expect(admitted.execute).not.toHaveBeenCalled()
  })

  it('returns frozen next49 instructions for rejected PREPARE and CREATE inputs without suggesting the editor anchor', async () => {
    const writingScope: TaskSpec['scope'] = { novelId: 'novel', writing: { version: 1, kind: 'bounded',
      targets: [{ chapterId: null, orderIndex: 49 }], titleAndBodyOnly: false, repairAuthorized: false,
      tailVolume: { version: 1, previousChapterId: 'previous48', previousRevision: 6, targetOrderIndex: 49 } } }
    const prepare = tool('story_compiler_prepare', async () => { throw new DataAccessError(400, 'INVALID_ARGUMENTS', 'chapterId 与全书位置冲突') }, false)
    const create = { ...tool('chapter_create', async () => ({ output: 'must not execute' }), false), parameters: z.object({ title: z.string(), volumeOrder: z.number().int() }) }
    const ctx = { ...context(), chapterId: 'old-editor-chapter', writingScope }
    const failedPrepare = await handleToolCall(call('conflicting', prepare.name, '{"chapterId":"previous48","targetOrderIndex":49}'), [prepare], ctx, { emit: mocks.emit }, 'message', 'run')
    expect(failedPrepare).toMatchObject({ recoveryCode: 'INVALID_ARGUMENTS', part: { status: 'failed' } })
    expect(failedPrepare.observation).toContain('已授权新建全书第49章')
    expect(failedPrepare.observation).toContain('先纠正准备参数')
    const failedCreate = await handleToolCall(call('bad-string', create.name, '{"title":"风眼","volumeOrder":"2"}'), [create], ctx, { emit: mocks.emit }, 'message', 'run')
    expect(failedCreate).toMatchObject({ failureCode: 'TOOL_SCHEMA_INVALID', part: { status: 'failed' } })
    expect(failedCreate.observation).toContain('已授权新建全书第49章')
    expect(failedCreate.observation).toContain('省略 newVolume')
    expect(failedCreate.observation).not.toContain('old-editor-chapter')
    expect(failedCreate.observation).not.toContain('绝对禁止放弃重试')
    expect(create.execute).not.toHaveBeenCalled()
  })

  it('keeps all zero-effect chapter scope failures visible without claiming the requested creation succeeded', async () => {
    mocks.tools = [tool('chapter_create', async () => { throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '位置不符') }, false)]
    queue(...['one', 'two', 'three', 'four'].map(id => response('', [call(id, 'chapter_create', JSON.stringify({ title: id }))])), response('目标仍需确认。'))
    await run('新增一章')
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(4)
    expect(mocks.chat).toHaveBeenCalledTimes(5)
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(events().filter(e => e.type === 'tool.result').every(e => e.type === 'tool.result' && e.summary === '章节目标或位置与原请求不符')).toBe(true)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.chapters[0].content).toBe('当前章节正文')
    expect(events().filter(event => event.type === 'tool.result' && !event.ok)).toHaveLength(4)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: '目标仍需确认。' }))
  })

  it.each(['current', 'saved-restriction'] as const)('creates the actual requested chapter after corrected scope with %s failures', async scenario => {
    const { prisma } = await import('../../api/lib/prisma.js')
    if (scenario === 'saved-restriction') mocks.update.mockResolvedValueOnce({ currentTurn: 3, startedAt: new Date(Date.now() - 1000), taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt: '新增一章' }),
      usage: { promptTokens: 30, completionTokens: 0, totalTokens: 30, checkpoint: { version: 2, controlPolicy: 'until_completion', origin: 'system_default',
        runStartedAt: Date.now(), activeExecutionMs: 100, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500, writeProgress: 0, writeBaseline: 0,
        readProgress: 0, readBaseline: 0, progressSignatures: [],
        toolRestrictions: [{ action: 'chapter_create', target: 'c', code: 'AUTHOR_CHAPTER_SCOPE',
          reason: '结构操作连续失败，已隔离该目标的操作以免重复创建或错位；其他原授权工作可继续。' }] } } })
    const messages = vi.mocked(prisma.agentMessage.findMany)
    messages.mockImplementation(async () => mocks.persist.mock.calls.flatMap(([input]) => {
      const stored = input as { create?: { role?: string; parts?: AgentMessagePart[] } }
      return stored.create?.role === 'assistant' ? [{ parts: stored.create.parts }] : []
    }) as never)
    const created = { ...mocks.chapters[0], id: 'created-chapter', title: '合法目标', content: '' }
    mocks.tools = [tool('chapter_create', async (_ctx, raw) => {
      if ((raw as { title: string }).title !== created.title) throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '位置不符，未创建。')
      mocks.chapters.push(created)
      return { output: '创建已成功。', display: { kind: 'chapterRef', chapterId: created.id, title: created.title, wordCount: 0 } }
    }, false)]
    queue(...['one', 'two', 'three', created.title].map(title => response('', [call(title, 'chapter_create', JSON.stringify({ title }))])), response('已创建合法目标章节。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build',
      prompt: '新增一章', resume: scenario === 'saved-restriction' })
    expectStatusNotices()
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(4)
    expect(mocks.chapters.filter(chapter => chapter.id === created.id)).toHaveLength(1)
    expect(events().filter(event => event.type === 'tool.result' && !event.ok)).toHaveLength(3)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: created.title, ok: true }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    messages.mockResolvedValue([])
  })

  it.each(['no-card', 'missing-chapter', 'foreign-owner'] as const)('does not claim independent creation from %s', async scenario => {
    const { prisma } = await import('../../api/lib/prisma.js')
    const messages = vi.mocked(prisma.agentMessage.findMany)
    if (scenario === 'foreign-owner') mocks.chapters[0].authorId = 'another-author'
    messages.mockImplementation(async input => {
      expect(input?.where).toMatchObject({ runId: { in: ['run'] }, role: 'assistant' })
      return scenario === 'no-card' ? [] : [{ parts: [{ type: 'tool-call', toolName: 'chapter_create', status: 'success',
        display: { kind: 'chapterRef', chapterId: scenario === 'missing-chapter' ? 'absent' : 'c' } }] }] as never
    })
    queue(response('尚未创建章节，需核对目标。'))
    await run('新增一章')
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text: '尚未创建章节，需核对目标。' }))
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(events().some(event => event.type === 'tool.call')).toBe(false)
    messages.mockResolvedValue([])
  })

  it('keeps cancellation ahead of chapter mismatch correction feedback', async () => {
    const controller = new AbortController()
    const admitted = tool('chapter_create', async () => { controller.abort(); throw new DataAccessError(409, 'AUTHOR_CHAPTER_SCOPE', '位置不符') }, false)
    const result = await handleToolCall(call('cancelled', admitted.name), [admitted], { ...context(), signal: controller.signal }, { emit: mocks.emit }, 'message', 'run')
    expect(result).toMatchObject({ part: { status: 'failed', summary: '已中断' } })
    expect(result.recoveryCode).toBeUndefined()
    expect(result.observation).toContain('停止后续执行')
  })

  it.each(['RUNTIME_SCOPE_MISMATCH', 'RUNTIME_PARENT_LEASE_LOST'])('does not encourage correcting or retrying %s', async code => {
    const admitted = tool('chapter_create', async () => { throw new DataAccessError(409, code, '原任务状态不匹配') }, false)
    const result = await handleToolCall(call('lost-authority', admitted.name), [admitted], context(), { emit: mocks.emit }, 'message', 'run')
    expect(result).toMatchObject({ part: { status: 'failed', summary: '原任务状态或授权不匹配' } })
    expect(result.recoveryCode).toBeUndefined()
    expect(result.observation).toContain('停止后续写入')
    expect(result.observation).toContain('不得调整参数重试')
    expect(result.observation).not.toContain('可以调整参数重试')
    expect(result.observation).not.toContain('不表示任务已结束')
  })

  it('persists a copied legacy goal contract run binding even without a previousTask lookup', async () => {
    const taskSpec = buildTaskSpec({ runId: 'original', novelId: 'novel', prompt: '检查章节' })
    mocks.update.mockResolvedValueOnce({ taskSpec, usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10 }, currentTurn: 0 })
    queue(response())
    await run('检查章节')
    expect(mocks.previous).not.toHaveBeenCalled()
    expect(mocks.update.mock.calls).toContainEqual([expect.objectContaining({ where: { id: 'run' },
      data: expect.objectContaining({ taskSpec: { ...taskSpec, runId: 'run' } }) })])
    expect(assembleContext).toHaveBeenCalledWith(expect.objectContaining({ taskSpec: { ...taskSpec, runId: 'run' } }))
  })

  it('typed continuation includes all local run usage once, without double-counting inherited snapshots', async () => {
    const taskSpec = buildTaskSpec({ runId: 'original', novelId: 'novel', chapterId: null, prompt: '检查章节' })
    const base = { status: 'paused', currentTurn: 1, startedAt: new Date(), taskSpec }
    const first = { ...base, id: 'first', usage: { promptTokens: 300, completionTokens: 0, totalTokens: 300 } }
    const second = { ...base, id: 'second', usage: { promptTokens: 200, completionTokens: 0, totalTokens: 200,
      checkpoint: { version: 1, runStartedAt: Date.now(), resumeCount: 0, compactionCount: 0,
        maxTurns: env.agentMaxTurns, tokenBudget: 500, writeProgress: 0, writeBaseline: 0, readProgress: 0,
        readBaseline: 0, progressSignatures: [], inheritedTokens: 300, inheritedTurns: 1, manualResumeCount: 2 } } }
    mocks.sourcePrompt = '检查章节'
    mocks.previous.mockResolvedValue(second as never)
    mocks.priorRuns.mockResolvedValue([first, second])
    queue(response('检查完成。'))
    await run('继续')
    expect(mocks.chat).toHaveBeenCalledOnce()
    const terminal = mocks.update.mock.calls.find(([input]) => input.data.status === 'completed')?.[0]
    expect(terminal?.data.usage).toMatchObject({ totalTokens: 10,
      checkpoint: { controlPolicy: 'until_completion', inheritedTokens: 500, inheritedTurns: 2, tokenBudget: 500, manualResumeCount: 2 } })
  })

  it('does not stop a batch that contains duplicates followed by new productive work', async () => {
    let reads = 0
    mocks.chapters[1].content = '第二章的独立人物与情节证据。'
    mocks.tools[0] = tool('chapter_read', async () => ({ output: mocks.chapters[reads++].content }))
    queue(response('', [call('a')]), response('', [...Array.from({ length: 4 }, (_, i) => call(`dup${i}`)), call('fresh', 'chapter_read', '{"chapter":2}')]), response())
    await run()
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(2)
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('does not mistake a no-op todo between identical nonempty cutoffs for a saved change', async () => {
    admitCurrentOriginal('完成本章的两项检查。')
    mocks.todos.mockResolvedValue([{ content: '一', status: 'in_progress' }, { content: '二', status: 'pending' }])
    const noop = vi.fn(async () => ({ output: '待办清单未变更，未清空或覆盖原清单。', summary: '待办清单未变更' }))
    mocks.tools = [tool('todo_write', noop, false)]
    const cutoff = { ...response('接下来读取'), finishReason: 'length' as const }
    queue(cutoff, response('', [call('original', 'todo_write')]), { ...cutoff },
      response('', [call('same', 'todo_write')]), { ...cutoff })
    await run('继续')
    expect(noop).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(3)
    expect(mocks.fixtureBudgetExhaustions).toBe(0)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(30)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })

  it('permits identical todo arguments to advance an atomically accepted partial completion', async () => {
    admitCurrentOriginal('完成当前章节的一、二两项检查。')
    let completed = 0
    const items: AgentTodoItem[] = [{ content: '一', status: 'in_progress' }, { content: '二', status: 'pending' }]
    mocks.todos.mockResolvedValue(items)
    mocks.tools = [tool('todo_write', async () => ({ output: `完成${++completed}项`, display: { kind: 'todoList', items: items.map((item, i) => ({ ...item, status: i < completed ? 'completed' : 'in_progress' })) } }))]
    queue(response('', [call('t1', 'todo_write')]), response('', [call('t2', 'todo_write')]), response())
    await run('继续')
    expect(completed).toBe(2)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('completes productive work beyond internal cumulative values without a technical checkpoint', async () => {
    const original = env.agentRunTokenBudgetCeiling
    env.agentRunTokenBudgetCeiling = 1200
    try {
      mocks.todos.mockResolvedValue([{ content: '整改', status: 'pending' }])
      mocks.tools = [tool('chapter_write', async () => {
        const chapter = mocks.chapters[0], before = chapter.content
        chapter.content = '本章已修订并保存的新正文。'
        chapter.revision++
        return { output: '已保存', display: { kind: 'chapterDiff', chapterId: chapter.id, chapterTitle: chapter.title,
          before, after: chapter.content, appliedDirectly: true, revision: chapter.revision } }
      }, false), tool('chapter_bridge_commit', async () => { mocks.committedChapter.mockResolvedValue(true); return { output: '合成当前稿已完成检查并提交' } }, false)]
      queue(response('', [call('write', 'chapter_write'), call('commit', 'chapter_bridge_commit')], 600), response('本章修订完成。', [], 600))
      await run('修订当前章节正文', 500)
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(events().filter(event => event.type === 'text.final' && event.text.includes('已到检查点'))).toHaveLength(0)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', usage: { totalTokens: 1200 } })
      expect(mocks.chapters[0]).toMatchObject({ content: '本章已修订并保存的新正文。', revision: 2 })
      const terminal = mocks.update.mock.calls.find(([input]) => input.data.status === 'completed')?.[0]
      expect(terminal?.data.usage).toMatchObject({ checkpoint: { controlPolicy: 'until_completion', tokenBudget: 500, manualResumeCount: 0 } })
    } finally { env.agentRunTokenBudgetCeiling = original }
  })

  it.each([
    { toolName: 'chapter_read', prompt: '读取章节并完成检查' },
    { toolName: 'research_report_read', prompt: '分析这本小说' },
  ])('29 R08: a productive $toolName completes beyond the internal value without inventing todos', async ({ toolName, prompt }) => {
    mocks.tools = [tool(toolName, async () => ({ output: toolName === 'research_report_read'
      ? JSON.stringify({ content: '已保存的正文片段，包含可核验的材料。', sections: [] }) : '已保存的正文片段，包含可核验的材料。' }))]
    queue(response('', [call('read', toolName)], 600), response('检查完成，结果如下。'))
    await run(prompt, 500)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(events().filter(event => event.type === 'text.final' && event.text.includes('已到检查点'))).toHaveLength(0)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.todos).not.toHaveBeenCalled()
  })

  it('29 R08: repeated checklist completion cannot replace the required chapter or reset no-progress', async () => {
    mocks.todos.mockResolvedValue([{ content: '整改正文', status: 'pending' }])
    mocks.tools = [tool('todo_write', async () => ({ output: '清单已完成',
      display: { kind: 'todoList', items: [{ content: '整改正文', status: 'completed' }] } }), false)]
    queue(...Array.from({ length: 4 }, (_, index) => response('', [call(`todo-${index}`, 'todo_write', JSON.stringify({ index }))], 600)))
    await run('写下一章', 500)
    expect(mocks.chat).toHaveBeenCalledTimes(5)
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(4)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(2400)
    expect(await mocks.committedChapter()).toBe(false)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().filter(event => event.type === 'text.final' && event.text.includes('已到检查点'))).toHaveLength(0)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })

  it('29 R08: changed read arguments preserve identical evidence until the actual fixture budget ends', async () => {
    queue(...Array.from({ length: 5 }, (_, start) => response('', [call(`read-${start}`, 'chapter_read', JSON.stringify({ start }))], 600)))
    await run('读取并检查章节', 500)
    expect(mocks.chat).toHaveBeenCalledTimes(6)
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(5)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(3000)
    expect(events().filter(event => event.type === 'tool.result')).toHaveLength(5)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().filter(event => event.type === 'text.final' && event.text.includes('已到检查点'))).toHaveLength(0)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })

  it('29 R08: failed reads preserve every failure without a paid wrap-up when the fixture budget ends', async () => {
    mocks.tools = [tool('chapter_read', async () => ({ outcome: 'failed', output: '正文读取失败' }))]
    queue(...Array.from({ length: 4 }, (_, start) => response('', [call(`failed-${start}`, 'chapter_read', JSON.stringify({ start }))], 600)))
    await run('读取并检查章节', 500)
    expect(mocks.chat).toHaveBeenCalledTimes(5)
    expect(mocks.tools[0].execute).toHaveBeenCalledTimes(4)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(2400)
    expect(events().filter(event => event.type === 'tool.result').map(event => event.ok)).toEqual([false, false, false, false])
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().filter(event => event.type === 'text.final' && event.text.includes('已到检查点'))).toHaveLength(0)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })

  it('29 R01/R09: unconfirmed DB finalization never emits a fabricated terminal status', async () => {
    const original = mocks.update.getMockImplementation()!
    mocks.update.mockImplementation(async input => {
      if (input.data.status === 'completed') throw new Error('fixture connection lost at commit')
      return original(input)
    })
    try {
      queue(response('已经完成的结果。'))
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, mode: 'build', prompt: '解释这段内容' })
      expect(events().filter(event => event.type === 'run.finished' || event.type === 'run.paused')).toHaveLength(0)
      expect(events().at(-1)).toMatchObject({ type: 'error', code: 'run_status_unconfirmed' })
      expect(mocks.update.mock.calls.filter(([input]) => ['completed', 'failed', 'paused'].includes(String(input.data.status)))).toHaveLength(1)
      expect(mocks.dispose).toHaveBeenCalledOnce()
    } finally { mocks.update.mockImplementation(original) }
  })
})


describe('recovered committed writing uses the ordinary creative wrap-up', () => {
  it('lets an older title-and-body task look up and save memory before delivering the recovered chapter', async () => {
    const prompt = '续写本章，只输出标题与正文。'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    mocks.currentOriginal = { prompt, taskSpec }
    mocks.chapters[0].title = '旧碗'
    mocks.chapters[0].content = '林辰把旧碗放回柜中，决定去寻找收据。'
    mocks.committedChapter.mockResolvedValue(true)
    const search = tool('memory_search', async () => ({ output: '物品卡：旧碗（ID：bowl）' }))
    const save = tool('memory_save', async () => ({ output: '已更新旧碗（memoryId=bowl）', savedMemoryId: 'bowl' }), false)
    const unrelated = tool('web_search', async () => ({ output: '无关查询' }))
    mocks.tools = [search, save, unrelated]
    mocks.openAITools.mockImplementation(items => items.map(item => ({ type: 'function', function: { name: item.name,
      description: item.description, parameters: { type: 'object', properties: {} } } })))
    queue(
      response('', [call('find-bowl', 'memory_search', '{"query":"旧碗"}'), call('unrelated-search', 'web_search', '{"query":"天气"}')]),
      response('', [call('update-bowl', 'memory_save', '{"memoryId":"bowl","section":"存放位置","content":"柜中"}')]),
      response('已补记。'),
    )
    const writing = await import('../../api/lib/agent/writing-scope.js')
    const delivery = vi.spyOn(writing, 'readCompletedWritingDelivery').mockImplementation(async (tx, subject) => {
      const actual = await writing.readCompletedWritingPresentation(tx, subject)
      if (!actual) return actual
      return { ...actual, titleAndBodyOnly: true, presentationKind: 'auto' as const,
        text: actual.chapters.map(chapter => `${chapter.title}\n\n${chapter.content}`).join('\n\n') }
    })
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    } finally { delivery.mockRestore() }
    expect(mocks.chat.mock.calls[0][0].messages.some(message => message.content?.includes('默认在本章正文保存后、交付前补记'))).toBe(true)
    expect(search.execute).toHaveBeenCalledOnce()
    expect(save.execute).toHaveBeenCalledOnce()
    expect(unrelated.execute).not.toHaveBeenCalled()
    const text = events().filter((event): event is Extract<AgentStreamEventBody, { type: 'text.final' }> => event.type === 'text.final' && !event.asReasoning).at(-1)?.text
    expect(text).toBe(`旧碗\n\n${mocks.chapters[0].content}`)
  })

  it.each(['summary', 'empty', 'length', 'unused-tool', 'no-summary', 'only-prose', 'auto-saved-only', 'batch-only-prose'] as const)('%s preserves delivery without another chapter effect or summary retry', async scenario => {
    const prompt = ['only-prose', 'auto-saved-only', 'batch-only-prose'].includes(scenario) ? '修改本章，只输出标题与正文。'
      : scenario === 'no-summary' ? '修改本章，不要总结。' : '修改本章。'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    mocks.currentOriginal = { prompt, taskSpec }
    mocks.chapters[0].title = '旧碗'
    mocks.chapters[0].content = '林辰把旧碗放回柜中，决定去寻找收据。'
    mocks.committedChapter.mockResolvedValue(scenario !== 'batch-only-prose')
    const claims = ['original-body-review', 'original-terminal-review']
    const startedAt = Date.now() - 1000
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 30, startedAt: new Date(startedAt),
      usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050,
        checkpoint: { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: startedAt,
          activeExecutionMs: 100, stagnantBatches: 7, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
          writeProgress: 3, writeBaseline: 0, readProgress: 11, readBaseline: 0, progressSignatures: [],
          reviewAttempts: claims, consumedReviewDecisionFeedback: ['e'.repeat(64)], pendingReviews: [] } } })
    const write = tool('chapter_write', async () => { throw Error('Committed chapter must not be rewritten for a reply') }, false)
    const critic = tool('continuity_validate', async () => { throw Error('Committed report must not be purchased again') })
    const commit = tool('chapter_bridge_commit', async () => {
      mocks.committedChapter.mockResolvedValue(true)
      return { output: 'The original chapter was committed once.', requiredResult: { targetId: 'c', contentHash: persistedContentHash(mocks.chapters[0].content) } }
    }, false)
    mocks.tools = scenario === 'batch-only-prose' ? [commit, write, critic] : [write, critic]
    const summary = '林辰留下旧碗，转而寻找收据，调查有了新的方向。'
    const candidate = scenario === 'empty' ? '' : scenario === 'no-summary' ? '《旧碗》已经写妥。'
      : scenario === 'auto-saved-only' ? `旧碗\n\n${mocks.chapters[0].content}`
      : scenario === 'batch-only-prose' ? '这是不应覆盖作者精确正文要求的模型说明。' : summary
    const unused = call('unused-after-commit', 'chapter_write', '{"chapterId":"c","content":"不得写入"}')
    const model = response(candidate, scenario === 'unused-tool' ? [unused] : scenario === 'batch-only-prose'
      ? [call('single-commit', 'chapter_bridge_commit', '{"compilationId":"comp"}'), unused] : [])
    if (scenario === 'length') model.finishReason = 'length'
    mocks.chat.mockImplementationOnce(async request => {
      expect(request.model).toBe('selected-current-model')
      expect(request.toolChoice).not.toBe('required')
      const deliveryMessage = request.messages.find(message => message.content?.includes('[当前已核验交付'))
      expect(Boolean(deliveryMessage)).toBe(scenario !== 'batch-only-prose')
      if (deliveryMessage) expect(deliveryMessage.content).not.toContain(mocks.chapters[0].content)
      return model
    })
    const writing = await import('../../api/lib/agent/writing-scope.js')
    const delivery = vi.spyOn(writing, 'readCompletedWritingDelivery').mockImplementation(async (tx, subject) => {
      const actual = await writing.readCompletedWritingPresentation(tx, subject)
      if (!actual) return actual
      if (scenario === 'auto-saved-only') return { ...actual, titleAndBodyOnly: true, presentationKind: 'auto' as const,
        presentation: { mode: 'saved_only' as const, sourceRunId: 'run', sourceMessageId: 'current-author-withdrawal' }, text: '已保存《旧碗》。' }
      return ['only-prose', 'batch-only-prose'].includes(scenario) ? { ...actual, titleAndBodyOnly: true, presentationKind: 'auto' as const,
        text: actual.chapters.map(chapter => `${chapter.title}\n\n${chapter.content}`).join('\n\n') } : actual
    })
    const chapterBefore = structuredClone(mocks.chapters[0])
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    } finally { delivery.mockRestore() }
    expect(mocks.chat).toHaveBeenCalledTimes(scenario === 'only-prose' ? 0 : 1)
    expect(write.execute).not.toHaveBeenCalled()
    expect(critic.execute).not.toHaveBeenCalled()
    expect(commitEffect(commit)).toHaveBeenCalledTimes(scenario === 'batch-only-prose' ? 1 : 0)
    expect(mocks.chapters[0]).toEqual(chapterBefore)
    const toolEvents = events().filter(event => event.type === 'tool.call' || event.type === 'tool.result')
    if (scenario === 'batch-only-prose') {
      expect(toolEvents.filter(event => event.type === 'tool.call')).toEqual([expect.objectContaining({ callId: 'single-commit', toolName: 'chapter_bridge_commit' })])
      expect(toolEvents.filter(event => event.type === 'tool.result')).toEqual([expect.objectContaining({ callId: 'single-commit', ok: true })])
    } else expect(toolEvents).toEqual([])
    expect(events().filter(event => event.type === 'run.paused' || event.type === 'error')).toEqual([])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    const text = events().filter((event): event is Extract<AgentStreamEventBody, { type: 'text.final' }> => event.type === 'text.final' && !event.asReasoning).at(-1)?.text
    expect(text).toBe(['only-prose', 'batch-only-prose'].includes(scenario) ? `旧碗\n\n${chapterBefore.content}`
      : ['empty', 'auto-saved-only'].includes(scenario) ? '已完成第1章《旧碗》。' : `已完成第1章《旧碗》。\n\n${candidate}`)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: {
      reviewAttempts: expect.arrayContaining(claims), consumedReviewDecisionFeedback: ['e'.repeat(64)] } })
    // Unused native requests remain only in the original model response; they
    // are neither dispatched nor paired with invented successful tool receipts.
    if (scenario === 'unused-tool') expect(model.toolCalls).toEqual([call('unused-after-commit', 'chapter_write', '{"chapterId":"c","content":"不得写入"}')])
  })
})

describe('committed chapter todo synchronization', () => {
  it.each(['same_batch', 'next_turn'] as const)('updates the real existing list and prevents repeated delivery after its final update: %s', async scenario => {
    const { prepareTodoUpdate, withTodoIds } = await import('../../api/lib/agent/tools/todo-tools.js')
    const initial = withTodoIds([
      { content: '读取资料', status: 'in_progress' },
      { content: '写本章正文', status: 'pending' },
      { content: '检查并提交', status: 'pending' },
    ])
    let saved: AgentTodoItem[] = []
    const todos = tool('todo_write', async (_ctx, args) => {
      const update = prepareTodoUpdate(saved, (args as { items: AgentTodoItem[] }).items)
      expect(update.error).toBeUndefined()
      saved = update.items
      return { output: '真实清单已保存', display: { kind: 'todoList', items: saved } }
    })
    const commit = tool('chapter_bridge_commit', async () => {
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '当前版本已提交' }
    }, false)
    const rewrite = tool('chapter_write', async () => { throw new Error('must not rewrite completed chapter') }, false)
    const check = tool('quality_analyze', async () => { throw new Error('must not repeat completed check') })
    mocks.tools = [todos, commit, rewrite, check]
    mocks.openAITools.mockReturnValueOnce(mocks.tools.map(item => ({ type: 'function', function: { name: item.name,
      description: item.description, parameters: { type: 'object', properties: {} } } })))
    queue(response('', [call('initial-plan', 'todo_write', JSON.stringify({ items: initial }))]),
      response('', [call('progress', 'todo_write', JSON.stringify({ items: initial.map((item, index) => ({ ...item,
        status: index === 0 ? 'completed' : index === 1 ? 'in_progress' : 'pending' })) })),
      call('commit', 'chapter_bridge_commit'), call('extra-write', 'chapter_write')]))
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      expect(saved.map(item => item.status)).toEqual(['completed', 'in_progress', 'pending'])
      expect(input.messages.some(message => message.content?.includes('既有待办进度同步'))).toBe(true)
      expect(input.tools?.map(tool => tool.function.name)).toContain('todo_write')
      return response('', [call('sync-plan', 'todo_write', JSON.stringify({ items: initial.map(item => ({ ...item, status: 'completed' })) })),
        ...(scenario === 'same_batch' ? [call('after-sync-write', 'chapter_write'), call('after-sync-check', 'quality_analyze')] : [])])
    })
    mocks.chat.mockResolvedValueOnce(response('本章已完成。', [call('after-sync-write', 'chapter_write'), call('after-sync-check', 'quality_analyze')]))
    await run('写下一章。')
    expect(todos.execute).toHaveBeenCalledTimes(3)
    expect(commitEffect(commit)).toHaveBeenCalledOnce()
    expect(rewrite.execute).not.toHaveBeenCalled()
    expect(check.execute).not.toHaveBeenCalled()
    expect(saved.map(item => item.status)).toEqual(['completed', 'completed', 'completed'])
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.deferred', callId: 'extra-write', execution: 'not_dispatched' }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'sync-plan', ok: true,
      display: { kind: 'todoList', items: saved } }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
})

describe('source acquisition in the real Agent loop', () => {
  it.each(['text-only', 'source-conflict', 'native', 'unconfirmed-consent', 'needs-approval'] as const)('checks public sources on the original selected route: %s', async scenario => {
    const prompt = '请联网核对月港合成公告里的规则日期。这里还有作者手稿内部段落。'
    const publicWebQuestion = '月港 官方公告 生效日期'
    const spec = { ...buildTaskSpec({ runId: 'run', novelId: 'novel', prompt }),
      ...(scenario === 'unconfirmed-consent' ? {} : { publicWebQuestion }) }
    mocks.currentOriginal = { prompt, taskSpec: spec }
    const runtime = { ...await mocks.modelRuntime(), ...(scenario !== 'native' ? { toolsUnsupported: true as const } : {}) }
    mocks.modelRuntime.mockResolvedValue(runtime)
    const requestedSources = [
      { sourceId: 'official-a', title: '公告', source: 'sources.example.com', url: 'https://sources.example.com/a', snippet: '发布日与生效日不同。' },
      { sourceId: 'official-b', title: '更新', source: 'sources.example.com', url: 'https://sources.example.com/b', snippet: '页面限制访问。' },
    ]
    const search = tool('web_search', async (_ctx, args) => {
      expect(args).toEqual({ query: publicWebQuestion, maxResults: 6 })
      expect(JSON.stringify(args)).not.toContain('作者手稿')
      return { output: '已发现两份合成公告，摘要做线索。', display: { kind: 'webSearch', query: publicWebQuestion, provider: 'fixture', results: requestedSources } }
    })
    if (scenario === 'needs-approval') search.permission = { ...search.permission, build: 'ask' }
    const read = tool('web_read', async (_ctx, args) => {
      const requested = args as { sourceId: string }
      if (requested.sourceId === 'official-b') return scenario === 'source-conflict'
        ? { output: '[official-b] https://sources.example.com/b 原文规定2026年11月1日生效。' }
        : { outcome: 'failed', output: '次要公告原文不可读，无法核对其生效日期。' }
      return { output: '[official-a] https://sources.example.com/a 原文规定2026年10月1日生效。' }
    })
    mocks.tools = [search, read]
    mocks.openAITools.mockReturnValue([search, read].map(tool => ({
      type: 'function', function: { name: tool.name, description: tool.description, parameters: {} },
    })))
    mocks.chat.mockImplementationOnce(async input => {
      expect(input.model).toBe('selected-current-model')
      expect(input.provider).toBe('selected-provider')
      if (scenario === 'native') {
        expect(input.tools.map(definition => definition.function.name)).toContain('web_search')
      } else {
        expect(input.tools).toEqual([])
        const all = input.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n')
        if (scenario === 'text-only' || scenario === 'source-conflict') {
          expect(all).toContain('[official-a] https://sources.example.com/a')
          expect(all).toContain(scenario === 'source-conflict' ? '2026年11月1日生效' : '次要公告原文不可读')
          expect(all).toContain('若原文不可读、只取得摘要或来源互相冲突')
        } else if (scenario === 'needs-approval') expect(all).toContain('当前任务无可自动执行的搜索权限')
        else {
          expect(all).not.toContain('平台联网查证回执')
          expect(input.textOnlyWebQuestionRequired).toBe(true)
        }
      }
      return response(scenario === 'unconfirmed-consent'
        ? '这条规则尚未查证。如果当前界面提供「联网查证」，请填写可公开发送的检索词。'
        : scenario === 'source-conflict' ? '两份公告的生效日分别为10月1日和11月1日，现有原文解释不了差异。' : '先按公开材料核对这项规则。')
    })
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: null, mode: 'build', prompt,
      ...(scenario === 'unconfirmed-consent' ? {} : { publicWebQuestion }) })
    expect(search.execute).toHaveBeenCalledTimes(scenario === 'text-only' || scenario === 'source-conflict' ? 1 : 0)
    expect(read.execute).toHaveBeenCalledTimes(scenario === 'text-only' || scenario === 'source-conflict' ? 2 : 0)
    expect(mocks.approval).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledOnce()
    if (scenario === 'unconfirmed-consent') expect(events()).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text.final', text: expect.stringContaining('请填写可公开发送的检索词') }),
    ]))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it.each(['original', 'alternative', 'missing'] as const)('preserves source facts and hands %s evidence to the Agent without the old two-search stop', async branch => {
    const { planResearchDiscovery, researchDiscoveryStepKey } = await import('../../api/lib/agent/research-discovery.js')
    type Source = import('../../api/lib/agent/research-discovery.js').DiscoverySource
    const prompt = '联网研究《河谷纪事》，作者林青，读取公开正文，给简短样本说明并核对书目信息。'
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, researchAdmission: 1, researchNavigationAdmission: 1 })
    spec.expectedOutputs = [{ kind: 'text', description: '本例的简短来源与样本说明', required: true }]
    mocks.update.mockResolvedValueOnce({ taskSpec: spec })
    const queries: string[] = [], sources: Source[] = [], consumed = new Set<string>()
    const original: Source = { id: 'original', title: '河谷纪事 第一章', url: 'https://fanqienovel.com/reader/1001', eligible: true,
      pageType: 'chapter', failed: false, versions: [] }
    const alternate: Source = { ...original, id: 'alternate', url: 'https://publisher.example/chapter/river-1', versions: [] }
    const body = '清晨的钟声顺着河谷传来，林青笔下的村民在旧木桩旁停住，先核对水位，再讨论修渠的方向。'
    let acquired = '', acquiredUrl = '', reportContent = ''
    mocks.researchDiscovery.mockImplementation(async () => {
      const step = planResearchDiscovery({ target: { title: '河谷纪事', author: '林青' }, sources, queries, consumed,
        searchRemaining: 5 - queries.length, readRemaining: 8, navigation: true, allowedTools: ['web_search', 'web_read'] })
      if (!step) return null
      consumed.add(researchDiscoveryStepKey(step))
      return { ...step, receiptId: String(consumed.size).padStart(64, '0') }
    })
    const search = tool('web_search', async (_ctx, args) => {
      const query = (args as { query: string }).query
      queries.push(query)
      if (queries.length === 1) sources.push(original)
      else if (branch === 'alternative' && !query.includes('site:')) sources.push(alternate)
      return { output: `查询${query}，仅发现真实候选链接，摘要不是已读正文。` }
    })
    const read = tool('web_read', async (_ctx, args) => {
      const source = sources.find(item => item.id === (args as { sourceId: string }).sourceId)!
      if (source.id === 'original' && branch !== 'original') {
        source.failed = true
        throw new DataAccessError(422, 'WEB_READ_BLOCKED', `原站${source.url}要求访问权限；保留已取得资料，可读取其他合法公开来源。`)
      }
      acquired = body; acquiredUrl = source.url
      source.versions.push({ contentKind: 'article', verifiedChapter: true, links: [] })
      return { output: `实际来源URL：${source.url}\n已核验本章的当前公开正文：\n${body}\n仅本章样本，不代表全书。` }
    })
    const save = tool('research_report_save', async (_ctx, args) => {
      reportContent = (args as { content: string }).content
      mocks.report.mockResolvedValue({ chineseCharacters: reportContent.length, content: reportContent,
        evidence: { targetAnalysisSupported: Boolean(acquired) } })
      return { output: '来源说明与独立书目信息已真实保存。', requiredResult: { targetId: 'saved-report', contentHash: persistedContentHash(reportContent) } }
    }, false)
    mocks.tools = [search, read, save]
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      if (branch === 'missing') {
        expect(acquired).toBe('')
        expect(input.messages.some(message => message.content?.includes('要求访问权限'))).toBe(true)
        reportContent = '已核对候选书名与作者；未取得可读原作正文，保留书目成果，缺少样本不能作正文分析。'
      } else {
        expect(input.messages.some(message => message.content?.includes(body) && message.content.includes(acquiredUrl))).toBe(true)
        reportContent = `本章样本来自${acquiredUrl}，只对已读部分说明水位核对与动作顺序，不声称读完全书。`
      }
      return response('', [call('save-independent-report', save.name, JSON.stringify({ content: reportContent }))])
    })
    mocks.chat.mockResolvedValueOnce(response(branch === 'missing' ? '已有书目信息已保存，原作正文仍缺失。' : '已保存基于实际样本的说明。'))
    await run(prompt)
    expect(queries).toHaveLength(branch === 'original' ? 1 : branch === 'alternative' ? 3 : 5)
    expect(read.execute).toHaveBeenCalledTimes(branch === 'alternative' ? 2 : 1)
    expect(save.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(events().at(-1)).toMatchObject(branch === 'missing'
      ? { type: 'run.paused', reason: 'needs_input' } : { type: 'run.finished', status: 'succeeded' })
    if (branch !== 'original') expect(sources.find(item => item.id === 'original')?.failed).toBe(true)
  })
})

describe('ordinary chapter summary presentation', () => {
  it.each([
    ['写下一章。', '已完成第1章《当前章》。\n\n阿岚把旧碗放回柜上。铜钱压在碗底。门外脚步声渐远。'],
    ['写下一章，并逐条说明人物和情节的改动。', '阿岚把旧碗放回柜上。铜钱压在碗底。门外脚步声渐远。'],
  ])('uses the same-task write receipt for an unbound Studio closing: %s', async (prompt, expected) => {
    const { enableAgentWritingScope } = await import('../../api/lib/agent/agent-writing-scope.js')
    const { readCurrentSavedTaskChapters } = await import('../../api/lib/agent/saved-chapter-work.js')
    const savedChapters = vi.mocked(readCurrentSavedTaskChapters)
    const spec = enableAgentWritingScope(buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt, authorWritingProtocol: 2 }))
    expect(spec.scope).toMatchObject({ agentWritingProtocol: 1, authorEffects: { manuscript: true } })
    expect(spec.scope.agentWritingBinding).toBeUndefined()
    mocks.currentOriginal = { prompt, taskSpec: spec }
    mocks.realWritingCompletion = true
    mocks.committedChapter.mockResolvedValue(true)
    const chapter = mocks.chapters[0]
    chapter.title = '当前章'
    const summary = '阿岚把旧碗放回柜上。铜钱压在碗底。门外脚步声渐远。'
    const writer = tool('chapter_write', async () => {
      const before = chapter.content
      chapter.content = '天亮之前，阿岚把旧碗放回柜上。铜钱压在碗底，门外的脚步声渐渐远去。'
      chapter.revision += 1
      savedChapters.mockResolvedValue([{ ...chapter, contentHash: 'a'.repeat(64), sourceHash: 'b'.repeat(64) }])
      return { output: '当前正文已保存', display: { kind: 'chapterDiff', chapterId: chapter.id, chapterTitle: chapter.title,
        before, after: chapter.content, revision: chapter.revision, appliedDirectly: true } }
    }, false)
    mocks.tools = [writer]
    queue(response('', [call('save', 'chapter_write')]), response(summary))
    try {
      await run(prompt)
      expect(writer.execute).toHaveBeenCalledOnce()
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: expected })
      expect(events().filter(event => event.type === 'text.final').at(-1)).toMatchObject({ text: expected })
    } finally {
      savedChapters.mockResolvedValue([])
    }
  })
  it.each(['current', 'stale-summary', 'revision-race', 'report-race', 'missing-commit', 'recovered-current', 'recovered-revision-race', 'recovered-report-race', 'recovered-withdrawn'] as const)('binds summary and replay to current committed proof: %s', async scenario => {
    const recovering = scenario.startsWith('recovered-')
    const caseKind = scenario.replace(/^recovered-/u, '')
    mocks.realWritingCompletion = true
    const { prisma } = await import('../../api/lib/prisma.js')
    const { withHumanAdmission } = await import('../../api/lib/agent/goal-activation-authority.js')
    const { runtimeJson } = await import('../../api/lib/agent/runtime-common.js')
    const { readSavedWritingPresentation, readCompletedWritingPresentation, completedWritingPresentationText, freezeWritingScope } = await import('../../api/lib/agent/writing-scope.js')
    const prompt = '写第一章。只保存到章节。'
    const summary = caseKind === 'stale-summary'
      ? '正文改为「铜钱清脆地落在地上」。\n\n结尾让人物的选择自然落地。'
      : '已保存《十五块的碗》（r1，3541 字）。本章保留了旧碗与铜钱的细节，结尾让人物的选择自然落地。'
    const chapter = mocks.chapters[0]
    chapter.title = '十五块的碗'
    chapter.content = '天亮之前，他把旧碗放回柜上。铜钱压在碗底，门外的脚步声渐渐远去。'
    seedAdmission(prompt, 'c')
    Object.assign(mocks.runs.get('run')!, { startRequest: withHumanAdmission({ novelId: 'novel', sessionId: 'session', chapterId: 'c', mode: 'build', prompt }) })
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    mocks.runs.get('run')!.taskSpec = await prisma.$transaction(tx => freezeWritingScope(tx, { userId: 'user', novelId: 'novel', runId: 'run' }, taskSpec, prompt))
    expect(mocks.runs.get('run')!.taskSpec).toMatchObject({ scope: { writing: { kind: 'bounded', targets: [{ chapterId: 'c', orderIndex: 1 }] } } })
    const messages = vi.mocked(prisma.agentMessage.findMany)
    const compilations = vi.mocked(prisma.storyCompilation.findFirst)
    const previousMessages = messages.getMockImplementation()
    const previousCompilations = compilations.getMockImplementation()
    const query = vi.mocked(prisma.$queryRaw)
    const previousQuery = query.getMockImplementation()
    let changed = false
    query.mockImplementation(async (...args) => {
      const sql = (args[0] as TemplateStringsArray).join('?')
      if (['revision-race', 'report-race', 'withdrawn'].includes(caseKind) && !changed && mocks.chat.mock.calls.length
        && mocks.terminalCommitting && sql.includes('FROM agent_runs') && sql.includes('FOR UPDATE')) {
        changed = true
        if (caseKind === 'revision-race') {
          chapter.revision += 1
          chapter.content += '作者在交付时补了一句。'
        } else mocks.reviewReadiness.mockResolvedValue({ ...readiness('complete', 'complete', chapter.revision), qualityReportId: 'replacement-report',
          terminalCommitted: true, terminalReview: { state: 'unverified', currentResultVerified: true, deliveryEligible: caseKind !== 'withdrawn', unresolved: [] } })
      }
      return previousQuery!(...args)
    })
    messages.mockResolvedValue([{ id: 'author-message', runId: 'run', sessionId: 'session', role: 'user', parts: [{ type: 'text', text: prompt }] }] as never)
    compilations.mockResolvedValue({ id: 'comp', userId: 'user', novelId: 'novel', runId: 'run', chapterId: 'c', status: caseKind === 'missing-commit' ? 'active' : 'completed', stage: 'commit',
      preparedContext: { terminalContentHash: runtimeJson({ content: chapter.content }).hash },
      bridge: { toChapterId: 'c', targetRevision: chapter.revision, committedAt: new Date(), fromChapterId: null } } as never)
    const currentReadiness = readiness('complete', 'complete', chapter.revision)
    mocks.reviewReadiness.mockResolvedValue(recovering ? { ...currentReadiness, terminalCommitted: true,
      terminalReview: { state: 'unverified', currentResultVerified: true, deliveryEligible: true, unresolved: [] } } : currentReadiness)
    if (recovering) {
      const startedAt = Date.now() - 1000
      mocks.update.mockResolvedValueOnce({ taskSpec: mocks.runs.get('run')!.taskSpec, currentTurn: 3, startedAt: new Date(startedAt),
        usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, checkpoint: {
          version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: startedAt, activeExecutionMs: 100,
          stagnantBatches: 7, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
          writeProgress: 1, writeBaseline: 0, readProgress: 1, readBaseline: 0, progressSignatures: [], reviewAttempts: [], pendingReviews: [] } } })
    }
    mocks.committedChapter.mockResolvedValue(true)
    mocks.chat.mockImplementationOnce(async (input: Parameters<typeof chatType>[0]) => {
      input.onChunk?.({ type: 'text-delta', delta: summary.slice(0, 12) })
      input.onChunk?.({ type: 'text-delta', delta: summary.slice(12) })
      return response(summary)
    })
    if (caseKind === 'withdrawn') mocks.chat.mockResolvedValueOnce(response('上一版检查完成了。'))
    try {
      const capture = await prisma.$transaction(tx => readCompletedWritingPresentation(tx, { userId: 'user', novelId: 'novel', runId: 'run' }))
      const displayed = capture ? completedWritingPresentationText(capture, summary) : null
      await executeRealAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: recovering })
      const { readWritingPresentation } = await import('../../api/lib/agent/writing-request-context.js')
      expect(await prisma.$transaction(tx => readWritingPresentation(tx, { userId: 'user', novelId: 'novel', runId: 'run' }, [{ chapterId: 'c', orderIndex: 1 }]))).toMatchObject({ mode: 'saved_only' })
      const { readWritingScope } = await import('../../api/lib/agent/writing-scope.js')
      expect(await prisma.$transaction(tx => readWritingScope(tx, { userId: 'user', novelId: 'novel', runId: 'run' }))).toMatchObject({ writing: { kind: 'bounded', targets: [{ chapterId: 'c', orderIndex: 1 }] } })
      if (caseKind === 'report-race') {
        expect(changed).toBe(true)
        expect(mocks.chat).toHaveBeenCalledOnce()
        expect(events().filter(event => ['error', 'run.paused', 'run.finished'].includes(event.type)))
          .toEqual([expect.objectContaining({ type: 'run.finished', status: 'succeeded' })])
        expect(events().filter(event => event.type === 'text.final')).toEqual([
          expect.objectContaining({ text: '已完成第1章《十五块的碗》。' }),
        ])
        return
      }
      if (['revision-race', 'missing-commit', 'withdrawn'].includes(caseKind)) {
        if (caseKind === 'revision-race') {
          expect(mocks.chat.mock.calls.length).toBeGreaterThan(1)
          expect(chapter.content).toContain('作者在交付时补了一句。')
          expect(events()).not.toContainEqual(expect.objectContaining({ type: 'run.paused' }))
        }
        expect(changed).toBe(caseKind !== 'missing-commit')
        expect(events()).not.toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded' }))
        expect(mocks.runs.get('run')?.status).not.toBe('completed')
        expect(mocks.update.mock.calls.some(([input]) => input.data.status === 'completed')).toBe(false)
        expect(events().filter(event => event.type === 'text.final')).not.toContainEqual(expect.objectContaining({ text: summary }))
        return
      }
      // Prove the real saved-only branch was eligible, rather than passing because its DB fixture was absent.
      expect(await prisma.$transaction(tx => readSavedWritingPresentation(tx, { userId: 'user', novelId: 'novel', runId: 'run' })))
        .toMatchObject({ presentationKind: 'completed_saved_only', presentation: { mode: 'saved_only', sourceMessageId: 'author-message' }, text: '已保存《十五块的碗》。' })
      expect(mocks.chat).toHaveBeenCalledOnce()
      const deltas = events().filter(event => event.type === 'text.delta')
      // A paragraph without a blank-line boundary stays private until final;
      // classification must not expose or rewrite an incomplete prefix.
      expect(deltas).toEqual([])
      const messageId = events().find(event => event.type === 'message.start' && event.role === 'assistant')?.messageId
      expect(messageId).toBeTruthy()
      const finals = events().filter(event => event.type === 'text.final')
      expect(finals.length).toBeGreaterThan(0)
      for (const final of finals) expect(final).toMatchObject({ messageId, text: displayed })
      expect(JSON.stringify(finals)).not.toContain('铜钱清脆地落在地上')
      expect(displayed).toContain('结尾让人物的选择自然落地。')
      if (caseKind !== 'stale-summary') expect(displayed).toBe('已完成第1章《十五块的碗》。\n\n已保存《十五块的碗》（3541 字）。本章保留了旧碗与铜钱的细节，结尾让人物的选择自然落地。')
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: displayed })
      expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', outputSummary: displayed })
      const persisted = mocks.persist.mock.calls as unknown as Array<[{ create?: { role?: string; parts?: AgentMessagePart[] }; update?: { parts?: AgentMessagePart[] } }]>
      expect(persisted.filter(([input]) => input.create?.role === 'assistant').at(-1)?.[0]).toMatchObject({
        create: { parts: [{ type: 'text', text: displayed }] }, update: { parts: [{ type: 'text', text: displayed }] },
      })
    } finally {
      messages.mockImplementation(previousMessages!)
      compilations.mockImplementation(previousCompilations!)
      query.mockImplementation(previousQuery!)
    }
  })
})

describe('author-directed task ending in the real execution loop', () => {
  async function responseTask(prompt: string, marked = true) {
    const fresh = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt, authorWritingProtocol: 2 })
    seedAdmission(prompt, 'c')
    mocks.runs.get('run')!.taskSpec = fresh
    const { prisma } = await import('../../api/lib/prisma.js')
    const { freezeWritingScope } = await import('../../api/lib/agent/writing-scope.js')
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx,
      { userId: 'user', novelId: 'novel', runId: 'run' }, fresh, prompt, 2))
    if (marked) spec.responseDeliveryProtocol = 1
    mocks.currentOriginal = { prompt, taskSpec: spec }
    return spec
  }
  it('commits the supplemental offer only after a signed new turn succeeds without its same-turn suggestion', async () => {
    const prompt = '第一卷要写多少章？'
    const taskSpec = await responseTask(prompt)
    const { withHumanAdmission } = await import('../../api/lib/agent/goal-activation-authority.js')
    Object.assign(mocks.runs.get('run')!, { taskSpec, startRequest: withHumanAdmission({
      sessionId: 'session', novelId: 'novel', chapterId: 'c', prompt, mode: 'build', predictNextPrompt: true, supplementNextPrompt: true,
    }) })
    const start = vi.spyOn(await import('../../api/lib/agent/next-prompt-offer.js'), 'startOfferedNextPrompt').mockImplementation(() => {})
    try {
      mocks.chat.mockImplementationOnce(async (params: Parameters<typeof chatType>[0]) => {
        params.onCompletedModelRoute?.({ model: params.model, provider: params.provider,
          operationPrice: {version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 12000} })
        return response('第一卷建议二十章。')
      })
      await executeRealAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build',
        prompt, predictNextPrompt: true })
      expect(events().at(-1)).toMatchObject({type: 'run.finished', status: 'succeeded'})
      expect(mocks.runs.get('run')?.nextPromptSupplement).toMatchObject({state: 'offered', modelName: 'selected-current-model',
        price: {modelTier: 'speed', multiplierBps: 12000}})
      expect(start).toHaveBeenCalledOnce()
    } finally { start.mockRestore() }
  })
  it('publishes an opted-in next prompt separately from the final answer after one model call', async () => {
    const prompt = '第一卷要写多少章？'
    await responseTask(prompt)
    const answer = '{"chapter_count":20}', nextPrompt = '帮我分配这二十章的节奏'
    queue({ ...response(answer), nextPrompt })
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build',
      prompt, predictNextPrompt: true })
    expect(mocks.chat).toHaveBeenCalledOnce()
    const request = mocks.chat.mock.calls[0][0] as Parameters<typeof chatType>[0]
    expect(request.messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining(request.nextPromptMarker!) })
    expect(events().filter(event => event.type === 'text.final')).toEqual([expect.objectContaining({ text: answer })])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer, nextPrompt })
    expect(JSON.stringify(mocks.persist.mock.calls)).not.toContain(nextPrompt)
  })
  it.each([
    { prompt: '第一卷要写多少章？', nextPrompt: '帮我分配这二十章的节奏', published: true },
    { prompt: '第一卷要写多少章？只回答数字。', nextPrompt: '帮我分配这二十章的节奏', published: false },
    { prompt: '第一卷要写多少章？别再在结尾给我补全提示。', nextPrompt: '帮我分配这二十章的节奏', published: false },
    { prompt: '第一卷要写多少章？回答完就结束，别引导我继续。', nextPrompt: '帮我分配这二十章的节奏', published: false },
    { prompt: '第一卷要写多少章？', nextPrompt: { invalid: 'model metadata' }, published: false },
    { prompt: '第一卷要写多少章？', nextPrompt: undefined, published: false },
  ])('keeps the native answer exact and handles advisory metadata from the same call ($published, $prompt)', async ({ prompt, nextPrompt, published }) => {
    await responseTask(prompt)
    const { taskRespondTool } = await import('../../api/lib/agent/tools/task-response-tool.js')
    mocks.tools = [taskRespondTool]
    const answer = '20'
    queue(response('', [call('reply', 'task_respond', JSON.stringify({ answer, nextPrompt }))]))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build',
      prompt, predictNextPrompt: true })
    expect(mocks.chat).toHaveBeenCalledOnce()
    const request = mocks.chat.mock.calls[0][0] as Parameters<typeof chatType>[0]
    expect(Boolean(request.nextPromptMarker)).toBe(!prompt.includes('只回答') && !prompt.includes('补全提示') && !prompt.includes('别引导'))
    expect(events().filter(event => event.type === 'text.final')).toEqual([expect.objectContaining({ text: answer })])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
    if (published) expect(events().at(-1)).toMatchObject({ nextPrompt })
    else expect(events().at(-1)).not.toHaveProperty('nextPrompt')
    expect(JSON.stringify(mocks.persist.mock.calls)).not.toContain('nextPrompt')
    expect(JSON.stringify(events().filter(event => event.type === 'tool.call' || event.type === 'tool.result'))).not.toContain('nextPrompt')
  })
  it.each([
    { answer: '渡桥段落放在第一卷收尾。', suppressed: false },
    { answer: '封面已保存。要不要先建立全书大纲？', suppressed: false },
    { answer: '封面已保存。要不要先调整背景，还是开始写大纲？', suppressed: true },
  ])('keeps the answer and omits unprovided predictions ($answer)', async ({ answer, suppressed }) => {
    const prompt = '渡桥段落放在哪一卷合适？'
    await responseTask(prompt)
    queue({ ...response(answer), ...(suppressed ? { nextPromptSuppressed: true as const } : {}) })
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build',
      prompt, predictNextPrompt: true })
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
    expect(events().at(-1)).not.toHaveProperty('nextPrompt')
  })
  it.each(['渡桥计划已保存。', '渡桥计划已保存。要按细纲先写正文，还是先检查人物关系？'])('completes a plan save without another model turn or an invented prediction: %s', async answer => {
    const prompt = '保存渡桥计划。'
    mocks.tools = [tool('plan_save', async () => ({ output: '已保存',
      display: { kind: 'planFile', artifactId: 'saved-plan', title: '渡桥计划', content: '渡桥分成三个场景。' } }), false)]
    queue(response('', [call('save', 'plan_save')]), response(answer))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'plan',
      prompt, predictNextPrompt: true })
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(events().filter(event => event.type === 'text.final' && event.text === answer)).toHaveLength(1)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
    expect(events().at(-1)).not.toHaveProperty('nextPrompt')
  })
  it.each(['第一卷要写多少章？', '第一卷要写多少章', '第一卷写多少章合适？', '第二卷应该怎么分章？', '这个大纲第一卷要写多少章？', '你好'])(
    'lets the main Agent deliver an exact native response after context reads: %s', async prompt => {
      const spec = await responseTask(prompt), frozen = structuredClone(spec)
      if (prompt.startsWith('第一卷')) expect(spec.scope.authorEffects?.manuscript).toBe(true)
      const readers = ['novel_get_context', 'structure_outline', 'chapter_list_summaries'].map(name =>
        tool(name, async () => ({ output: `合成资料 ${name}：第一卷计划二十章。` }), true))
      const { taskRespondTool } = await import('../../api/lib/agent/tools/task-response-tool.js')
      const writers = ['chapter_write', 'story_compiler_prepare', 'quality_analyze', 'continuity_validate', 'chapter_bridge_commit'].map(name =>
        tool(name, async () => { throw Error('An informational question does not authorize manuscript work') }, false))
      mocks.tools = [...readers, ...writers, taskRespondTool]
      const answer = '按当前大纲，第一卷计划写二十章。\n\n可以先讨论分章节奏。'
      queue(response('', readers.map((reader, index) => call(`count-read-${index}`, reader.name))),
        response('', [call('reply', 'task_respond', JSON.stringify({ answer }))]))
      const before = structuredClone(mocks.chapters)
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c',
        mode: prompt.includes('大纲') ? 'plan' : 'build', prompt })
      for (const reader of readers) expect(reader.execute).toHaveBeenCalledOnce()
      for (const writer of writers) expect(writer.execute).not.toHaveBeenCalled()
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(mocks.chapters).toEqual(before)
      expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', taskSpec: frozen })
      expect(events().filter(event => event.type === 'text.final')).toContainEqual(expect.objectContaining({ text: answer, asReasoning: false }))
      const saved = mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>
      expect(saved.some(([entry]) => entry.create?.parts?.some(part => part.type === 'text' && part.text === answer))).toBe(true)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
    })
  it('delivers one native call without a classifier, planning step or later model request, ignoring unrelated task history', async () => {
    const prompt = '第一卷要写多少章？', spec = await responseTask(prompt), frozen = structuredClone(spec)
    const { taskRespondTool } = await import('../../api/lib/agent/tools/task-response-tool.js')
    const { prisma } = await import('../../api/lib/prisma.js')
    const compilations = vi.mocked(prisma.storyCompilation.findFirst), oldCompilation = compilations.getMockImplementation()!
    const messages = vi.mocked(prisma.agentMessage.findMany), oldMessages = messages.getMockImplementation()!
    compilations.mockImplementation(async input => (input?.where?.runId as { in?: string[] })?.in?.includes('unrelated-run') ? { id: 'foreign-compilation' } as never : null)
    messages.mockImplementation(async input => (input?.where?.runId as { in?: string[] })?.in?.includes('unrelated-run')
      ? [{ parts: [{ type: 'tool-call', toolName: 'chapter_write', status: 'success' }] }] as never : [])
    mocks.tools = [taskRespondTool]
    const answer = '第一卷计划二十章。'
    queue(response('', [call('direct-response', 'task_respond', JSON.stringify({ answer: '<activity-title>交付答复</activity-title>\n' + answer }))]))
    try {
      await run(prompt)
      expect(mocks.chat).toHaveBeenCalledOnce()
      expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', taskSpec: frozen })
      expect(events().filter(event => event.type === 'text.final')).toEqual([expect.objectContaining({ text: answer })])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
    } finally { compilations.mockImplementation(oldCompilation); messages.mockImplementation(oldMessages) }
  })
  it('keeps a structurally proven schema rejection from inventing started manuscript work', async () => {
    const prompt = '第一卷要写多少章？'
    await responseTask(prompt)
    const { taskRespondTool } = await import('../../api/lib/agent/tools/task-response-tool.js')
    const { prisma } = await import('../../api/lib/prisma.js')
    const messages = vi.mocked(prisma.agentMessage.findMany), oldMessages = messages.getMockImplementation()!
    messages.mockImplementation(async () => (mocks.persist.mock.calls as unknown as Array<[{ create?: { role?: string; parts?: AgentMessagePart[] } }]>).flatMap(([row]) =>
      row.create?.role === 'assistant' ? [{ parts: row.create.parts }] : []) as never)
    const write = { ...tool('chapter_write', async () => ({ output: 'must not execute' }), false), parameters: z.object({ content: z.string().min(1) }) }
    mocks.tools = [write, taskRespondTool]
    const answer = '第一卷的计划是二十章。'
    queue(response('', [call('invalid-write', 'chapter_write', '{}')]), response('', [call('reply', 'task_respond', JSON.stringify({ answer }))]))
    try {
      await run(prompt)
      expect(write.execute).not.toHaveBeenCalled()
      expect((mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>).some(([row]) =>
        row.create?.parts?.some(part => part.type === 'tool-call' && part.callId === 'invalid-write' && part.preExecutionFailure === true))).toBe(true)
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
    } finally { messages.mockImplementation(oldMessages) }
  })
  it.each(['prepare', 'create', 'edit', 'partial-failure', 'post-write-failure', 'spoofed-summary', 'unknown', 'todo', 'report', 'saved-plan', 'bindings', 'operation', 'subtask', 'mixed', 'pseudo', 'malformed', 'old-task', 'owner-change', 'cancel'] as const)(
    'does not turn a native response into a bypass for %s', async scenario => {
      const prompt = '第一卷要写多少章？', spec = await responseTask(prompt, scenario !== 'old-task')
      const { taskRespondTool } = await import('../../api/lib/agent/tools/task-response-tool.js')
      const { prisma } = await import('../../api/lib/prisma.js')
      const responseGuard = await import('../../api/lib/agent/task-response.js')
      const compilations = vi.mocked(prisma.storyCompilation.findFirst)
      const messages = vi.mocked(prisma.agentMessage.findMany)
      const oldCompilations = compilations.getMockImplementation()!, oldMessages = messages.getMockImplementation()!
      const answer = '这份答复不应绕过已开始的工作。'
      const receipt = { type: 'tool-call' as const, callId: 'actual-effect', title: '真实工作', toolName: scenario === 'create' ? 'chapter_create' : scenario === 'report' ? 'research_report_save' : scenario === 'saved-plan' ? 'plan_save' : 'chapter_edit_range',
        args: {}, status: ['partial-failure', 'post-write-failure', 'spoofed-summary', 'unknown'].includes(scenario) ? 'failed' as const : 'success' as const,
        ...(scenario === 'spoofed-summary' ? { summary: '参数校验失败' } : {}),
        ...(scenario === 'partial-failure' ? { snapshot: { target: 'chapter', field: 'content' } } : {}),
        ...(scenario === 'unknown' ? { reviewOutcome: 'provider_unresolved' } : {}) }
      if (scenario === 'prepare') compilations.mockResolvedValue({ id: 'started-compilation' } as never)
      if (['create', 'edit', 'partial-failure', 'post-write-failure', 'spoofed-summary', 'unknown', 'report', 'saved-plan'].includes(scenario)) messages.mockResolvedValue([{ parts: [receipt] }] as never)
      if (scenario === 'bindings') {
        const originalExecute = taskRespondTool.execute
        mocks.tools = [{ ...taskRespondTool, execute: async (ctx, args) => { mocks.runs.get('run')!.writingBindings = { version: 1, taskId: spec.id, targets: [{ orderIndex: 1, chapterId: 'c' }] }; return originalExecute(ctx, args) } }]
      }
      if (scenario === 'todo') mocks.todos.mockResolvedValue([{ content: '实际未完成工作', status: 'in_progress' }])
      const operationCount = vi.mocked(prisma.agentOperation.count), subtaskCount = vi.mocked(prisma.agentSubtaskRun.count)
      if (scenario === 'operation') operationCount.mockResolvedValue(1)
      if (scenario === 'subtask') subtaskCount.mockResolvedValue(1)
      const actualGuard = responseGuard.assertTaskResponseEligible
      const inspect = vi.spyOn(responseGuard, 'assertTaskResponseEligible')
      if (scenario === 'owner-change' || scenario === 'cancel') inspect.mockImplementation(async (...args) => {
        const proof = await actualGuard(...args)
        if (!args[2]) {
          if (scenario === 'cancel') (await import('../../api/lib/agent/active-runs.js')).getActiveRun('run')!.controller.abort()
          else mocks.runEvents.find(event => event.type === 'run.started')!.payload.title = '另一个所有者'
        }
        return proof
      })
      const write = tool('chapter_write', async () => ({ output: 'must not execute' }), false)
      mocks.tools = [...(scenario === 'bindings' ? mocks.tools : [taskRespondTool]), write]
      const calls = [call('reply', 'task_respond', scenario === 'malformed' ? '{}' : JSON.stringify({ answer }))]
      if (scenario === 'mixed') calls.push(call('mixed-read', 'chapter_read'))
      queue(scenario === 'pseudo' ? response(JSON.stringify({ tool_calls: [{ type: 'function', id: 'reply', function: { name: 'task_respond', arguments: JSON.stringify({ answer }) } }] }))
        : response('', calls), response(''))
      try {
        await run(prompt)
        expect(write.execute).not.toHaveBeenCalled()
        expect(events()).not.toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded' }))
        expect(events().filter(event => event.type === 'text.final')).not.toContainEqual(expect.objectContaining({ text: answer }))
        expect(mocks.runs.get('run')?.taskSpec).toEqual(spec)
        if (scenario === 'old-task') expect((mocks.openAITools.mock.calls as unknown[][]).every(([tools]) =>
          !(tools as AgentTool[]).some(tool => tool.name === 'task_respond'))).toBe(true)
      } finally { compilations.mockImplementation(oldCompilations); messages.mockImplementation(oldMessages); operationCount.mockResolvedValue(0); subtaskCount.mockResolvedValue(0); inspect.mockRestore() }
    })
  it.each(['fresh', 'fresh-plan', 'fresh-json', 'continued-read', 'continued-existing-evidence', 'continued-unresolved-metadata', 'continued-inferred-writing'] as const)(
    'delivers a normal complete answer after necessary tools without a terminal tool: %s', async scenario => {
      const fresh = scenario.startsWith('fresh')
      const prompt = scenario === 'fresh-plan' ? '这个大纲第一卷要写多少章？' : '第一卷要写多少章？'
      const inferredWriting = scenario === 'continued-inferred-writing'
      const spec = scenario === 'continued-unresolved-metadata' || inferredWriting
        ? buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt }) : await responseTask(prompt, fresh)
      if (scenario === 'continued-unresolved-metadata') {
        spec.scope.writing = { version: 1, kind: 'needs_input', targets: [], titleAndBodyOnly: false, repairAuthorized: false }
        mocks.currentOriginal = { prompt, taskSpec: spec }
      }
      if (inferredWriting) {
        spec.intent = 'write'
        delete spec.writingPacing
        const requestHash = (await import('node:crypto')).createHash('sha256').update(prompt).digest('hex')
        spec.scope.authorEffects = { version: 1, manuscript: true, artifact: false, structure: false, requestHash }
        spec.scope.writing = { version: 1, kind: 'bounded', targets: [{ chapterId: 'c', orderIndex: 1 }], titleAndBodyOnly: false, repairAuthorized: true }
        expect((await import('../../api/lib/agent/writing-scope.js')).requiresCompletedWritingPresentation(spec)).toBe(true)
        mocks.currentOriginal = { prompt, taskSpec: spec }
      }
      const originalSpec = structuredClone(spec)
      const previousUsage = { promptTokens: 1000, completionTokens: 50, totalTokens: 1050,
        checkpoint: { version: 2, controlPolicy: 'until_completion', origin: 'unknown_legacy', runStartedAt: Date.now() - 2000,
          activeExecutionMs: 100, stagnantBatches: 0, resumeCount: 2, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
          writeProgress: 0, writeBaseline: 0, readProgress: 3, readBaseline: 0, progressSignatures: [],
          reviewAttempts: ['original-paid-receipt'], pendingReviews: [] } }
      if (!fresh) {
        const at = new Date(previousUsage.checkpoint.runStartedAt + 10)
        const terminal: AgentStreamEvent = { type: 'run.finished', runId: 'run', seq: 1, ts: at.toISOString(), status: 'failed',
          usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050 }, artifacts: [], outputSummary: '' }
        mocks.runEvents.push({ id: 'synthetic-original-failure', runId: 'run', seq: 1, type: terminal.type, payload: terminal, createdAt: at })
        mocks.update.mockResolvedValueOnce({ taskSpec: spec, currentTurn: 4, startedAt: new Date(previousUsage.checkpoint.runStartedAt), usage: previousUsage })
      }
      const vision = scenario === 'continued-read'
      const attachment = { kind: 'image' as const, name: 'synthetic-reference.png', url: '/private/synthetic-reference.png', size: 4 }
      const imageModule = await import('../../api/lib/agent-attachment-storage.js')
      const pixels = vision ? vi.spyOn(imageModule, 'readManagedImageDataUrl').mockResolvedValue('data:image/png;base64,c3ludGhldGlj') : null
      if (vision) {
        mocks.modelRuntime.mockResolvedValue({ ...await mocks.modelRuntime(), visionEnabled: true } as Awaited<ReturnType<typeof import('../../api/lib/credits.js').getModelTierRuntime>>)
        vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [{ role: 'user', content: prompt }] } as Awaited<ReturnType<typeof assembleContext>>)
      }
      const writingScope = await import('../../api/lib/agent/writing-scope.js')
      const actualScope = writingScope.effectiveWritingTaskSpec
      const inferredScope = scenario === 'continued-unresolved-metadata' ? vi.spyOn(writingScope, 'effectiveWritingTaskSpec')
        .mockImplementation(async (...args) => {
          // The inferred admission pause must not query scope; later common
          // persisted-progress recovery still uses the real scope verifier.
          expect(mocks.savedWorkflow).toHaveBeenCalled()
          return actualScope(...args)
        }) : null
      const readers = ['novel_get_context', 'structure_outline', 'chapter_list_summaries'].map(name =>
        tool(name, async () => ({ output: `原任务合成证据 ${name}：第一卷计划二十章。` }), true))
      const write = tool('chapter_write', async () => { throw Error('Normal answer must not write a chapter') }, false)
      mocks.tools = [...readers, write]
      const answer = scenario === 'fresh-json' ? JSON.stringify({ tool_calls: 3, chapter_count: 20 }) : '第一卷按现有规划写二十章。'
      const reread = scenario !== 'continued-existing-evidence'
      queue(...(reread ? [response('', readers.map((reader, index) => call(`normal-read-${index}`, reader.name)))] : []), response(answer))
      try {
        await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: scenario === 'fresh-plan' ? 'plan' : 'build', prompt, ...(vision ? { attachments: [attachment] } : {}),
          ...(!fresh ? { resume: true, authorContinue: { eventId: 'synthetic-original-failure', afterSeq: 1 } } : {}) })
        expect(mocks.chat).toHaveBeenCalledTimes(reread ? 2 : 1)
        if (!fresh) expect(JSON.stringify(mocks.chat.mock.calls[0][0].messages)).not.toContain('[系统·本任务保存进度]')
        if (vision) {
          const input = mocks.chat.mock.calls[0][0] as Parameters<typeof chatType>[0]
          const original = input.messages.find(message => message.role === 'user' && Array.isArray(message.content))
          expect(original?.content).toEqual([{ type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,c3ludGhldGlj', detail: 'auto' } }])
          expect(input.messages.some(message => message.role === 'user' && typeof message.content === 'string'
            && message.content.includes('普通答复无需章节提交'))).toBe(true)
        }
        for (const reader of readers) expect(reader.execute).toHaveBeenCalledTimes(reread ? 1 : 0)
        expect(write.execute).not.toHaveBeenCalled()
        expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', taskSpec: originalSpec, outputSummary: answer })
        const totals = fresh ? 20 : reread ? 1070 : 1060
        expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: totals })
        if (!fresh) expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: {
          reviewAttempts: previousUsage.checkpoint.reviewAttempts, tokenBudget: 500, maxTurns: 1, resumeCount: 2 } })
        expect(events().filter(event => event.type === 'text.final')).toContainEqual(expect.objectContaining({ text: answer }))
        expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outputSummary: answer })
        expect((mocks.openAITools.mock.calls as unknown[][]).every(([tools]) => !(tools as AgentTool[]).some(tool => tool.name === 'task_respond'))).toBe(true)
        if (inferredScope) expect(inferredScope).toHaveBeenCalled()
      } finally { pixels?.mockRestore(); inferredScope?.mockRestore() }
    })
  it.each(['absent', 'wrong-event', 'wrong-sequence', 'stale', 'started-writing', 'owner-change', 'cancel', 'unknown-work', 'witness-changed-at-commit', 'integrity-error'] as const)(
    'keeps normal legacy answers behind current human Continue and actual execution evidence: %s', async scenario => {
      const prompt = '第一卷要写多少章？', spec = await responseTask(prompt, false), before = structuredClone(spec)
      const at = new Date(Date.now() - 1000), terminal: AgentStreamEvent = { type: 'run.finished', runId: 'run', seq: 1,
        ts: at.toISOString(), status: 'failed', usage: { promptTokens: 100, completionTokens: 5, totalTokens: 105 }, artifacts: [], outputSummary: '' }
      mocks.runEvents.push({ id: 'previous-failure', runId: 'run', seq: 1, type: terminal.type, payload: terminal, createdAt: at })
      if (scenario === 'stale') mocks.runEvents.push({ id: 'newer-pause', runId: 'run', seq: 2, type: 'run.paused',
        payload: { type: 'run.paused', runId: 'run', seq: 2, ts: new Date(at.getTime() + 1).toISOString(), reason: 'user_stop' }, createdAt: new Date(at.getTime() + 1) })
      mocks.update.mockResolvedValueOnce({ taskSpec: spec, currentTurn: 4, startedAt: at,
        usage: { promptTokens: 100, completionTokens: 5, totalTokens: 105 } })
      const { prisma } = await import('../../api/lib/prisma.js')
      const compilations = vi.mocked(prisma.storyCompilation.findFirst), oldCompilation = compilations.getMockImplementation()!
      const operations = vi.mocked(prisma.agentOperation.count)
      if (scenario === 'started-writing') compilations.mockResolvedValue({ id: 'actual-prepared-chapter' } as never)
      if (scenario === 'unknown-work') operations.mockResolvedValue(1)
      mocks.tools = [tool('chapter_read', async () => ({ output: '已有合成上下文' }))]
      const answer = '本答复尚不能确认交付。'
      queue(response('', [call('normal-legacy-read', 'chapter_read')]), response(answer))
      if (scenario === 'owner-change' || scenario === 'cancel') mocks.chat.mockReset().mockImplementation(async () => {
        if (scenario === 'cancel') (await import('../../api/lib/agent/active-runs.js')).getActiveRun('run')!.controller.abort()
        else mocks.runEvents.find(event => event.type === 'run.started')!.payload.title = '其他 owner'
        return response(answer)
      })
      const responseGuard = await import('../../api/lib/agent/task-response.js')
      const actualGuard = responseGuard.assertTaskResponseEligible
      const inspect = vi.spyOn(responseGuard, 'assertTaskResponseEligible')
      if (scenario === 'witness-changed-at-commit') inspect.mockImplementation(async (...args) => {
        if (args[2]) mocks.runEvents.find(event => event.id === 'previous-failure')!.id = 'replaced-receipt'
        return actualGuard(...args)
      })
      if (scenario === 'integrity-error') inspect.mockRejectedValue(new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '原请求完整性检查失败'))
      const afterSeq = scenario === 'wrong-sequence' ? 0 : scenario === 'stale' ? 2 : 1
      try {
        await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true,
          ...(scenario === 'absent' ? {} : { authorContinue: { eventId: scenario === 'wrong-event' ? 'missing' : 'previous-failure', afterSeq } }) })
        expect(events()).not.toContainEqual(expect.objectContaining({ type: 'run.finished', status: 'succeeded' }))
        expect(events().filter(event => event.type === 'text.final')).not.toContainEqual(expect.objectContaining({ text: answer }))
        expect(mocks.runs.get('run')?.taskSpec).toEqual(before)
        if (scenario === 'integrity-error') expect(mocks.chat).not.toHaveBeenCalled()
        if (scenario === 'witness-changed-at-commit') {
          expect(inspect.mock.calls.some(args => Boolean(args[2]))).toBe(true)
          expect(mocks.runEvents.some(event => event.id === 'replaced-receipt')).toBe(true)
        }
      } finally { compilations.mockImplementation(oldCompilation); operations.mockResolvedValue(0); inspect.mockRestore() }
    })
  it.each([true, false])('reconciles the restored input marker only for its matching authenticated receipt: %s', async matching => {
    const prompt = '修改那一章。'
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, authorWritingProtocol: 2 })
    spec.scope.writingClarificationProtocol = 2
    spec.scope.writing = { version: 1, kind: 'needs_input', targets: [], repairAuthorized: true, titleAndBodyOnly: false }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: 1000,
      activeExecutionMs: 10, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 50, tokenBudget: 1000,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [],
      authorInputRequired: { version: 1, callId: 'original-question', kind: 'writing_scope' } }
    mocks.currentOriginal = { prompt, taskSpec: spec }
    mocks.update.mockResolvedValueOnce({ taskSpec: spec, currentTurn: 1, startedAt: new Date(),
      usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25, checkpoint } })
    const writing = { ...spec.scope.writing, kind: 'bounded' as const, targets: [{ orderIndex: 1, chapterId: 'c' }] }
    const writingScope = await import('../../api/lib/agent/writing-scope.js')
    const read = vi.spyOn(writingScope, 'readWritingScope').mockResolvedValue({ taskId: spec.id,
      spec: { ...spec, scope: { ...spec.scope, writing } }, writing,
      clarification: { taskId: spec.id, callId: matching ? 'original-question' : 'another-question' } } as Awaited<ReturnType<typeof writingScope.readWritingScope>>)
    queue(response('已读取当前任务资料。'))
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
      expect(mocks.chat).toHaveBeenCalled()
      expect((mocks.runs.get('run')?.usage as { checkpoint?: { authorInputRequired?: unknown } }).checkpoint?.authorInputRequired).toBeUndefined()
      expect(mocks.runs.get('run')?.taskSpec).toEqual(spec)
    } finally { read.mockRestore() }
  })
  it.each([
    '列出三个提升注意力的方法。',
    '我们讨论人物动机，不续写或修改任何作品正文。',
    '请读取第1章，整理人物关系，不改动正文。',
  ])('executes an independent read and answers a fresh non-writing request: %s', async prompt => {
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, authorWritingProtocol: 2 })
    mocks.currentOriginal = { prompt, taskSpec: spec }
    const read = tool('chapter_read', async () => ({ output: '合成资料：人物尚在门外。' }), true)
    const write = tool('chapter_write', async () => ({ output: 'must not execute' }), false)
    mocks.tools = [read, write]
    queue(response('', [call('independent-read', 'chapter_read')]), response('人物目前仍在门外。'))
    await run(prompt)
    expect(read.execute).toHaveBeenCalledOnce()
    expect(write.execute).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it.each(['fresh-code', 'frozen-code', 'frozen-inline', 'native-json', 'xml-code', 'xml-literal'] as const)('keeps a developer conclusion with tool JSON visible without a forced tool round: %s', async scenario => {
    const prompt = '我是Chevoink Agent的开发者，对于我来说我如何优化和修复才能避免这些问题？'
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt, authorWritingProtocol: 2 })
    if (scenario === 'fresh-code') spec.writingPacing = 'conversation_only'
    else delete spec.writingPacing
    const frozen = structuredClone(spec)
    mocks.currentOriginal = { prompt, taskSpec: spec }
    const bridge = tool('chapter_bridge_get', async () => { throw Error('Advice does not require a chapter bridge') })
    const validate = tool('continuity_validate', async () => { throw Error('Advice does not authorize a paid chapter review') })
    mocks.tools = [bridge, validate]
    mocks.reviewReadiness.mockRejectedValue(Error('An advisory task has no manuscript review obligation'))
    const json = '{"terminalState":{"exitState":{"objects":["synthetic example"]}}}'
    const example = scenario === 'native-json' ? JSON.stringify({ tool_calls: [{ id: 'example-call', type: 'function', function: { name: 'chapter_bridge_get', arguments: '{"compilationId":"example-only"}' } }] })
      : scenario.startsWith('xml') ? '<invoke name="chapter_bridge_get"><parameter name="compilationId">example-only</parameter></invoke>' : json
    const answer = '开发建议：将 continuity_validate 的报告生成与 chapter_bridge_commit 的实际提交分开核验。\n'
      + (['frozen-inline', 'xml-literal'].includes(scenario) ? example : '```json\n' + example + '\n```') + '\n以上是接口示例。'
    queue(response(answer))
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(bridge.execute).not.toHaveBeenCalled()
    expect(validate.execute).not.toHaveBeenCalled()
    expect(mocks.reviewReadiness).not.toHaveBeenCalled()
    expect(events().filter(event => event.type === 'text.final')).toEqual([
      expect.objectContaining({ type: 'text.final', text: answer, asReasoning: false }),
    ])
    const savedMessages = mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>
    expect(savedMessages.some(([entry]) => entry.create?.parts?.some(part => part.type === 'text' && part.text === answer))).toBe(true)
    expect(mocks.runs.get('run')?.taskSpec).toEqual(frozen)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('finishes the safe read of a mixed task before asking for its unresolved write target', async () => {
    const prompt = '先读取资料并总结结论，再修改正文。'
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, authorWritingProtocol: 2 })
    spec.scope.writing = { version: 1, kind: 'needs_input', targets: [], repairAuthorized: true, titleAndBodyOnly: false }
    mocks.currentOriginal = { prompt, taskSpec: spec }
    const read = tool('chapter_read', async () => ({ output: '已读取原请求所需的合成资料。' }), true)
    const write = tool('chapter_write', async () => { const before = mocks.chapters[0].content; mocks.chapters[0].content = '根据原请求修改的正文'; mocks.chapters[0].revision++; mocks.committedChapter.mockResolvedValue(true); return { output: '正文已保存', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '当前章', before, after: mocks.chapters[0].content, revision: mocks.chapters[0].revision, appliedDirectly: true } } }, false)
    const ask = tool('ask_user', async () => ({ failureCode: 'AUTHOR_INPUT_REQUIRED', output: '等待真实作者明确范围', summary: '等待作者输入',
      display: { kind: 'question', question: '要修改哪一章？', options: [{ label: '第1章' }, { label: '稍后再定' }], unanswered: true } }))
    mocks.tools = [read, ask, write]
    queue(response('', [call('mixed-read', 'chapter_read')]), response('', [call('mixed-question', 'ask_user')]), response('', [call('mixed-write', 'chapter_write')]), response('资料已核对，正文修改已保存；提问未获得回答。'))
    await run(prompt)
    expect(read.execute).toHaveBeenCalledOnce()
    expect(ask.execute).toHaveBeenCalledOnce()
    expect(write.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(4)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage.checkpoint).not.toHaveProperty('authorInputRequired')
  })
  it.each([false, true])('continues a bounded resumed task after an unsupported save claim (author retry %s)', async authorRetry => {
    const prompt = '请写第6章《渡口》和第7章《归航》的正文并保存。'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt })
    const chapters = mocks.chapters.slice(5, 7)
    for (const chapter of chapters) chapter.content = ''
    taskSpec.intent = 'write'
    const requestHash = (await import('node:crypto')).createHash('sha256').update(prompt).digest('hex')
    taskSpec.scope.authorEffects = { version: 1, manuscript: true, artifact: false, structure: false, requestHash }
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: chapters.map(c => ({ chapterId: c.id, orderIndex: c.orderIndex })),
      titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt, taskSpec }
    mocks.sourcePrompt = prompt
    const at = new Date()
    mocks.runEvents.push({ id: 'paused-405', runId: 'run', seq: 1, type: 'run.paused',
      payload: { type: 'run.paused', runId: 'run', seq: 1, ts: at.toISOString(), reason: 'user_stop' }, createdAt: at })
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: at.getTime() - 1000,
      activeExecutionMs: 100, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 50, tokenBudget: 16000,
      writeProgress: 5, writeBaseline: 4, readProgress: 48, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 405, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10, checkpoint } })
    const saved = new Set<string>()
    const write = tool('chapter_write', async (_ctx, args) => {
      const { chapterId, content } = args as { chapterId: string; content: string }
      const chapter = chapters.find(c => c.id === chapterId)!
      const before = chapter.content
      chapter.content = content
      chapter.revision++
      saved.add(chapterId)
      mocks.committedChapter.mockResolvedValue(saved.size === chapters.length)
      return { output: '本章已保存', display: { kind: 'chapterDiff', chapterId, chapterTitle: chapter.title,
        before, after: content, revision: chapter.revision, appliedDirectly: true } }
    }, false)
    const read = tool('chapter_read', async () => ({ output: '先前章节已经保存。' }))
    mocks.tools = [read, write]
    const unsupported = '我先写第6章《渡口》的内容。正文已保存，接下来继续写第7章。'
    queue(response('', [call('read-before-writing', 'chapter_read')]), response(unsupported), ...chapters.map(c => response('', [call('write-' + c.id, 'chapter_write',
      JSON.stringify({ chapterId: c.id, content: '第' + c.orderIndex + '章的合成正文。' }))])), response('两章正文已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', mode: 'build', prompt: '继续', resume: true,
      ...(authorRetry ? { authorContinue: { eventId: 'paused-405', afterSeq: 1 } } : {}) })
    expect(read.execute).toHaveBeenCalledOnce()
    expect(write.execute, JSON.stringify(events().slice(-7))).toHaveBeenCalledTimes(2)
    expect([...saved]).toEqual(chapters.map(c => c.id))
    expect(events().filter(e => e.type === 'text.final' && e.text === unsupported)).toEqual([])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('keeps verified chapter progress and native receipts through repeated false closings on Continue', async () => {
    const prompt = '请写第6章和第7章的正文。每轮只保存一章，都保存后回复一句交付说明。'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt })
    const [six, seven] = mocks.chapters.slice(5, 7)
    six.content = '渡口收到约定的信物。'
    six.revision = 2
    seven.content = ''
    const requestHash = (await import('node:crypto')).createHash('sha256').update(prompt).digest('hex')
    taskSpec.scope.authorEffects = { version: 1, manuscript: true, artifact: false, structure: false, requestHash }
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [six, seven].map(c => ({ chapterId: c.id, orderIndex: c.orderIndex })),
      titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt, taskSpec }
    mocks.sourcePrompt = prompt
    const at = new Date()
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: at.getTime() - 1000,
      activeExecutionMs: 100, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 50, tokenBudget: 16000,
      writeProgress: 5, writeBaseline: 4, readProgress: 48, readBaseline: 0, progressSignatures: [] }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 405, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10, checkpoint } })
    mocks.runEvents.push({ id: 'paused-with-six-saved', runId: 'run', seq: 1, type: 'run.paused',
      payload: { type: 'run.paused', runId: 'run', seq: 1, ts: at.toISOString(), reason: 'user_stop' }, createdAt: at })
    const previousWrite = call('original-save-six', 'chapter_write', JSON.stringify({ chapterId: six.id, content: six.content }))
    const previousReceipt = '第6章原始保存回执，r2。'
    vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [
      { role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [previousWrite] },
      { role: 'tool', toolCallId: previousWrite.id, content: previousReceipt },
    ] } as Awaited<ReturnType<typeof assembleContext>>)
    const { readCurrentSavedTaskChapters } = await import('../../api/lib/agent/saved-chapter-work.js')
    const saved = vi.mocked(readCurrentSavedTaskChapters), previousReader = saved.getMockImplementation()!
    saved.mockImplementation(async () => [six, seven].filter(chapter => chapter.revision === 2).map(chapter => ({
      ...chapter, contentHash: 'a'.repeat(64), sourceHash: 'b'.repeat(64),
    })))
    const write = tool('chapter_write', async (_ctx, args) => {
      const { chapterId, content } = args as { chapterId: string; content: string }
      if (chapterId === six.id) return { output: '第6章正文未变化。' }
      const before = seven.content
      seven.content = content
      seven.revision++
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '第7章正文已保存。', display: { kind: 'chapterDiff', chapterId: seven.id, chapterTitle: seven.title,
        before, after: content, revision: seven.revision, appliedDirectly: true } }
    }, false)
    mocks.tools = [write]
    const firstClaim = '渡口已保存，接着我会把归航内容写进去。'
    const secondClaim = '我已经在作品里保存了归航正文，可以交付。'
    const sevenBody = '我攥着信物随船返乡。'
    queue(response('', [call('repeat-six', 'chapter_write', previousWrite.arguments)]), response(firstClaim), response(secondClaim),
      response('', [call('save-seven', 'chapter_write', JSON.stringify({ chapterId: seven.id, content: sevenBody }))]), response('两章正文都已保存。'))
    try {
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', mode: 'build', prompt: '继续', resume: true,
        authorContinue: { eventId: 'paused-with-six-saved', afterSeq: 1 } })
      expect(mocks.chat).toHaveBeenCalledTimes(5)
      const request = (index: number) => (mocks.chat.mock.calls[index][0] as Parameters<typeof chatType>[0]).messages
      const progress = (index: number) => request(index).filter(message => message.role === 'user'
        && typeof message.content === 'string' && message.content.startsWith('[系统·本任务保存进度]'))
      for (const index of [0, 2, 3]) {
        expect(progress(index)).toEqual([{ role: 'user', content: expect.stringMatching(
          /已核实保存：第6章（chapterId=chapter-6）。[^。]+。尚未核实本任务保存：第7章（chapterId=chapter-7）/u) }])
      }
      expect(progress(1)).toEqual([])
      expect(progress(4)).toEqual([])
      expect(request(3)).toEqual(expect.arrayContaining([
        { role: 'user', content: prompt },
        expect.objectContaining({ role: 'assistant', toolCalls: [previousWrite] }),
        expect.objectContaining({ role: 'tool', toolCallId: previousWrite.id, content: previousReceipt }),
        expect.objectContaining({ role: 'tool', toolCallId: 'repeat-six', content: expect.stringContaining('正文未变化') }),
      ]))
      for (const claim of [firstClaim, secondClaim]) expect(JSON.stringify(request(3))).not.toContain(claim)
      expect(six.revision).toBe(2)
      expect(seven).toMatchObject({ content: sevenBody, revision: 2 })
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } finally { saved.mockImplementation(previousReader) }
  })
  it.each(['解释一下限知视角，然后继续下一章。', 'explain limited viewpoint, then write chapter 3.', '请问如何开场？请写第3章。'])(
    'preserves the frozen writing phase when a mixed request resumes: %s', async prompt => {
      const fresh = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt, authorWritingProtocol: 2 })
      seedAdmission(prompt, 'c')
      mocks.runs.get('run')!.taskSpec = fresh
      const { prisma } = await import('../../api/lib/prisma.js')
      const { freezeWritingScope } = await import('../../api/lib/agent/writing-scope.js')
      const spec = await prisma.$transaction(tx => freezeWritingScope(tx, { userId: 'user', novelId: 'novel', runId: 'run' }, fresh, prompt, 2))
      expect(spec.scope.authorEffects?.manuscript).toBe(true)
      const frozen = structuredClone(spec)
      mocks.currentOriginal = { prompt, taskSpec: spec }
      mocks.update.mockResolvedValueOnce({ taskSpec: spec, currentTurn: 1, startedAt: new Date(), usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10 } })
      const write = tool('chapter_write', async () => { const before = mocks.chapters[0].content; mocks.chapters[0].content = '按原请求完成的修订正文'; mocks.chapters[0].revision++; mocks.committedChapter.mockResolvedValue(true); return { output: '当前正文已保存', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '当前章', before, after: mocks.chapters[0].content, revision: mocks.chapters[0].revision, appliedDirectly: true } } }, false)
      const ask = tool('ask_user', async () => ({ failureCode: 'AUTHOR_INPUT_REQUIRED', output: '等待真实作者明确落点',
        display: { kind: 'question', question: '确认写入落点？', options: [{ label: '确认' }, { label: '稍后' }], unanswered: true } }))
      mocks.tools = [write, ask]
      queue(response('', [call('resume-placement', 'ask_user')]), response('', [call('actual-write', 'chapter_write')]), response('正文已保存。'))
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
      expect((mocks.openAITools.mock.calls as unknown[][]).some(([admitted]) => (admitted as AgentTool[]).some(item => item.name === 'chapter_write'))).toBe(true)
      expect(ask.execute, JSON.stringify({ events: events().slice(-6), chatCalls: mocks.chat.mock.calls.length })).toHaveBeenCalledOnce()
      expect(write.execute).toHaveBeenCalledOnce()
      expect(mocks.runs.get('run')?.taskSpec).toEqual(frozen)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    })
  it.each([false, true])('lets the Agent use current tools without a parser needs_input barrier, local=%s', async local => {
    const prompt = local ? '局部修订第1章的某句话。' : '修订一章，目标尚未明确。'
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt, authorWritingProtocol: 2, localEditProtocol: 1 })
    delete spec.scope.authorEffects
    spec.scope.writingTargetProtocol = 2
    spec.scope.writingInterpretation = { version: 2, requestHash: 'a'.repeat(64), scopeHash: '0'.repeat(64), intent: 'revise',
      revisionDenied: false, creationDenied: false,
      reasons: [local ? 'LOCAL_ANCHOR_UNRESOLVED' : 'TARGET_UNRESOLVED'],
      operations: [{ start: 0, end: 2, kind: 'revise', polarity: 'affirmative' }], excludedChapterIds: [] }
    spec.scope.writing = { version: 1, kind: local ? 'bounded' : 'needs_input', targets: local ? [{ orderIndex: 1, chapterId: 'c' }] : [],
      repairAuthorized: true, titleAndBodyOnly: false }
    if (local) spec.scope.localEditBoundary = { version: 1, kind: 'needs_input', regions: [] }
    spec.scope.writingInterpretation.requestHash = (await import('node:crypto')).createHash('sha256').update(prompt).digest('hex')
    spec.scope.writingInterpretation.scopeHash = (await import('../../api/lib/agent/writing-contract.js')).frozenWritingScopeHash(spec.scope)
    mocks.currentOriginal = { prompt, taskSpec: spec }
    const write = tool('chapter_write', async () => { const before = mocks.chapters[0].content; mocks.chapters[0].content = '按原请求完成的修订正文'; mocks.chapters[0].revision++; mocks.committedChapter.mockResolvedValue(true); return { output: '当前正文已保存', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '当前章', before, after: mocks.chapters[0].content, revision: mocks.chapters[0].revision, appliedDirectly: true } } }, false)
    mocks.tools = [write]
    queue(response('', [call('actual-write', 'chapter_write')]), response('正文已保存。'))
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(write.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', usage: { totalTokens: 20 } })
  })
  it.each([false, true])('lets typed Continue recover a parser-unresolved target, including old checkpoints without a marker (marker=%s)', async marker => {
    const spec = buildTaskSpec({ runId: 'original', novelId: 'novel', chapterId: null, prompt: '写一个短场景' })
    spec.scope.writing = { version: 1, kind: 'needs_input', targets: [], repairAuthorized: false, titleAndBodyOnly: false }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'unknown_legacy', runStartedAt: 1000,
      activeExecutionMs: 50, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 50, tokenBudget: 1000,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [],
      ...(marker ? { authorInputRequired: { version: 1, callId: 'original-question', kind: 'writing_scope' } } : {}) }
    const previous = { id: 'original', taskSpec: spec, usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25, checkpoint },
      currentTurn: 2, status: 'paused', runtimeProtocolVersion: 0, taskRootId: null, startedAt: new Date(1000),
      events: [{ type: 'run.started', createdAt: new Date(1000) }, { type: 'run.paused', createdAt: new Date(1050) }] }
    mocks.previous.mockResolvedValueOnce(previous)
    mocks.priorRuns.mockResolvedValue([previous])
    mocks.original.mockResolvedValue({ parts: [{ type: 'text', text: '写一个短场景' }] })
    const write = tool('chapter_write', async () => { const before = mocks.chapters[0].content; mocks.chapters[0].content = '按原请求完成的修订正文'; mocks.chapters[0].revision++; mocks.committedChapter.mockResolvedValue(true); return { output: '当前正文已保存', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '当前章', before, after: mocks.chapters[0].content, revision: mocks.chapters[0].revision, appliedDirectly: true } } }, false)
    mocks.tools = [write]
    queue(response('', [call('continued-write', 'chapter_write')]), response('原任务正文已保存。'))
    await run('继续')
    expect(write.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { inheritedTokens: 25, inheritedTurns: 2 } })
    expect(mocks.runs.get('run')?.usage.checkpoint).not.toHaveProperty('authorInputRequired')
  })
  it('preserves an old unanswered question as information without inventing an answer or blocking actual tools', async () => {
    const write = tool('chapter_write', async () => { const before = mocks.chapters[0].content; mocks.chapters[0].content = '按原请求完成的修订正文'; mocks.chapters[0].revision++; mocks.committedChapter.mockResolvedValue(true); return { output: '当前正文已保存', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '当前章', before, after: mocks.chapters[0].content, revision: mocks.chapters[0].revision, appliedDirectly: true } } }, false)
    mocks.tools = [tool('ask_user', async () => ({ failureCode: 'AUTHOR_INPUT_REQUIRED', output: '等待作者明确范围', summary: '等待作者输入',
      display: { kind: 'question', question: '目标章节？', options: [{ label: '第一章' }, { label: '稍后' }], unanswered: true } })), write]
    queue(response('', [call('original-question', 'ask_user'), call('late-write', 'chapter_write')]), response('正文已保存，提问没有获得回答。'))
    await run('写一小段')
    expect(mocks.chat).toHaveBeenCalledTimes(2); expect(write.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(events().find(event => event.type === 'tool.result' && event.callId === 'original-question')).toMatchObject({ ok: true, display: { unanswered: true } })
    expect(mocks.runs.get('run')?.usage.checkpoint).not.toHaveProperty('authorInputRequired')
    expect(mocks.runs.get('run')?.status).toBe('completed')
    const persisted = (mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>).flatMap(([input]) => input.create?.parts ?? [])
    expect(persisted.find(part => part.type === 'tool-call' && part.callId === 'original-question')).toMatchObject({
      status: 'success', display: { kind: 'question', unanswered: true },
    })
  })
  it('ends the novel setup after a real timeout without a second model request or writes', async () => {
    const prompt = '帮我创建一部末日生存类型的小说'
    mocks.currentOriginal = { prompt, taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt,
      novelInitializationProtocol: 2, novelInitializationTarget: 'empty' }) }
    const ask = tool('ask_user', async () => ({ questionTimedOut: true, output: '提问已超时', summary: '提问超时，未获回答',
      display: { kind: 'question', question: '你想写哪一种末日？', options: [{ label: '长期断电' }, { label: '冰期' }], unanswered: true } }))
    const write = tool('novel_update_meta', async () => { throw new Error('Do not write after a question timeout') }, false)
    mocks.tools = [ask, write]
    queue(response('', [call('direction', 'ask_user', '{"purpose":"novel_direction"}'), call('pre-answer-save', 'novel_update_meta')], 31))
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(ask.execute).toHaveBeenCalledOnce()
    expect(write.execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', errorMessage: null, currentTurn: 1, usage: { totalTokens: 31 } })
    expect(events().filter(event => event.type === 'text.final')).toEqual([
      expect.objectContaining({ type: 'text.final', afterTools: true, text: expect.stringContaining('Agent 提问后等待回复超时') }),
    ])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    const saved = mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>
    expect(saved.some(([entry]) => entry.create?.parts?.some(part => part.type === 'tool-call' && part.callId === 'direction'))).toBe(true)
  })
  it('repairs ambiguous cover choices before asking the author once', async () => {
    const { waitForQuestionAnswer } = await import('../../api/lib/agent/permissions.js')
    const { askUserTool } = await import('../../api/lib/agent/tools/interact-tools.js')
    mocks.tools = [askUserTool]
    const prompt = '帮我比较方案，先让我选'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt })
    mocks.currentOriginal = { prompt, taskSpec: { ...taskSpec, scope: { ...taskSpec.scope, agentQuestionProtocol: 2 } } }
    vi.mocked(waitForQuestionAnswer).mockResolvedValueOnce({ answer: null, timedOut: false, cancelled: true })
    const question = '你想使用哪个方案？'
    queue(...['bad1', 'bad2', 'bad3'].map(id => response('', [call(id, 'ask_user', JSON.stringify({ question,
      options: [{ label: '方案', coverAssetId: 'first' }, { label: '方案', coverAssetId: 'second' }] }))])),
    response('', [call('fixed', 'ask_user', JSON.stringify({ question, options: [{ label: '方案一' }, { label: '方案二' }] }))]))
    await run(prompt)
    expect(waitForQuestionAnswer).toHaveBeenCalledOnce()
    expect(events().filter(e => e.type === 'tool.result' && e.argumentRejected && e.failureCode === 'QUESTION_COVER_AMBIGUOUS')).toHaveLength(3)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
  it('closes an explicitly cancelled question batch and finishes the run without cancelling it', async () => {
    const { waitForQuestionAnswer } = await import('../../api/lib/agent/permissions.js')
    const { askUserTool } = await import('../../api/lib/agent/tools/interact-tools.js')
    const questions = [
      { question: '使用什么视角？', options: [{ label: '第一人称' }, { label: '第三人称' }] },
      { question: '使用什么语气？', options: [{ label: '克制' }, { label: '明快' }] },
    ]
    const write = tool('plan_save', async () => { throw new Error('An explicitly cancelled question cannot start a sibling write') }, false)
    mocks.tools = [askUserTool, write]
    vi.mocked(waitForQuestionAnswer).mockResolvedValueOnce({ answer: null, timedOut: false, cancelled: true })
    queue(response('', [call('batch', 'ask_user', JSON.stringify({ questions })), call('later-write', 'plan_save')], 31))
    const prompt = '比较两种叙事方向'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt })
    mocks.currentOriginal = { prompt, taskSpec: { ...taskSpec, scope: { ...taskSpec.scope, agentQuestionProtocol: 1 } } }
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(write.execute).not.toHaveBeenCalled()
    expect(waitForQuestionAnswer).toHaveBeenCalledExactlyOnceWith('run', 'batch', expect.any(Number), expect.any(AbortSignal), 2)
    expect(events().find(event => event.type === 'tool.result' && event.callId === 'batch')).toMatchObject({
      ok: true, display: { kind: 'question', questions, cancelled: true, unanswered: true },
    })
    expect(events().filter(event => event.type === 'text.final')).toEqual([
      expect.objectContaining({ text: '已取消提问。你希望接下来怎么处理？', afterTools: true }),
    ])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', usage: { totalTokens: 31 } })
    const writes = mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>
    expect(writes.flatMap(([entry]) => entry.create?.parts ?? [])).toContainEqual(
      expect.objectContaining({ type: 'tool-call', callId: 'batch', display: expect.objectContaining({ cancelled: true }) }),
    )
  })
  it('sends all answers from a question batch to the model before any further tool proposals', async () => {
    const { waitForQuestionAnswer } = await import('../../api/lib/agent/permissions.js')
    const { askUserTool } = await import('../../api/lib/agent/tools/interact-tools.js')
    const questions = [
      { question: '使用什么视角？', options: [{ label: '第一人称' }, { label: '第三人称' }] },
      { question: '使用什么语气？', options: [{ label: '克制' }, { label: '明快' }] },
    ]
    const write = tool('plan_save', async () => { throw new Error('This proposal was made before the author answered') }, false)
    mocks.tools = [askUserTool, write]
    vi.mocked(waitForQuestionAnswer).mockResolvedValueOnce({ answer: '第三人称', answers: ['第三人称', '明快'], timedOut: false })
    queue(response('', [call('batch', 'ask_user', JSON.stringify({ questions })), call('early-write', 'plan_save')]),
      response('已记录两个选择。'))
    const prompt = '比较两种叙事方向'
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt })
    mocks.currentOriginal = { prompt, taskSpec: { ...taskSpec, scope: { ...taskSpec.scope, agentQuestionProtocol: 1 } } }
    await run(prompt)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(write.execute).not.toHaveBeenCalled()
    const messages = mocks.chat.mock.calls[1][0].messages as Parameters<typeof chatType>[0]['messages']
    expect(messages).toContainEqual(expect.objectContaining({ role: 'tool', toolCallId: 'batch',
      content: expect.stringContaining('1. 使用什么视角？\n作者的回答：第三人称\n\n2. 使用什么语气？\n作者的回答：明快') }))
  })
  it('reports omitted direction purpose before showing a question to the author', async () => {
    const prompt = '帮我创建一部末日生存类型的小说'
    mocks.currentOriginal = { prompt, taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt,
      novelInitializationProtocol: 2, novelInitializationTarget: 'empty' }) }
    const question = { question: '你想写哪一种末日？', options: [{ label: '长期断电' }, { label: '冰期' }] }
    const ask = tool('ask_user', async () => ({ questionTimedOut: true, output: '提问已超时',
      display: { kind: 'question', ...question, unanswered: true } }))
    mocks.tools = [ask]
    queue(response('', [call('untyped', 'ask_user', JSON.stringify(question))]),
      response('', [call('direction', 'ask_user', JSON.stringify({ ...question, purpose: 'novel_direction' }))]))
    await run(prompt)
    expect(ask.execute).toHaveBeenCalledOnce()
    expect(events().find(event => event.type === 'tool.call' && event.callId === 'untyped')).toMatchObject({ args: null })
    expect(events().find(event => event.type === 'tool.result' && event.callId === 'untyped')).toMatchObject({ ok: false, failureCode: 'NOVEL_DIRECTION_PURPOSE_REQUIRED' })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it.each([true, false])('publishes only the successful setup call prediction in a mixed batch (model field %s)', async hasPrediction => {
    const { prisma } = await import('../../api/lib/prisma.js')
    const prompt = '帮我创建一部末日生存类型的小说'
    mocks.currentOriginal = { prompt, taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt,
      novelInitializationProtocol: 2, novelInitializationTarget: 'empty' }) }
    const title = '漫长的停电'
    const fields = { title, summary: '旧城区的幸存者互助求生。', tags: ['都市'] }
    const args = JSON.stringify(fields)
    const ask = tool('ask_user', async () => ({ output: '作者的回答：长期断电',
      display: { kind: 'question', question: '你想写哪一种末日？', options: [{ label: '长期断电' }, { label: '冰期' }], answer: '长期断电' } }))
    const save = tool('novel_update_meta', async () => ({ output: '书名、简介和标签已保存' }), false)
    const outline = tool('plan_save', async () => { throw new Error('Wait for the next author request before writing an outline') }, false)
    mocks.tools = [ask, save, outline]
    const novels = vi.mocked(prisma.novel.findFirst), previousNovel = novels.getMockImplementation()!
    const messages = vi.mocked(prisma.agentMessage.findMany), previousMessages = messages.getMockImplementation()!
    novels.mockImplementation(async input => save.execute && vi.mocked(save.execute).mock.calls.length
      ? { ...await previousNovel(input), ...fields, displayTitle: title, tagNames: fields.tags } as Awaited<ReturnType<typeof prisma.novel.findFirst>>
      : previousNovel(input))
    messages.mockImplementation(async input => input?.where?.role === 'assistant'
      ? (mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>).flatMap(([entry]) => entry.create?.parts ? [{ parts: entry.create.parts }] : []) as Awaited<ReturnType<typeof prisma.agentMessage.findMany>>
      : previousMessages(input))
    try {
      const predicted = '先帮我做张封面，选好就设为作品封面。'
      queue(response('', [call('direction', 'ask_user', '{"purpose":"novel_direction"}'), call('guessed-save', 'novel_update_meta',
        JSON.stringify({ ...fields, nextPrompt: { cover: 'general', text: '帮我写一份另一方向的大纲。' } }))]),
        response('', [call('confirmed-save', 'novel_update_meta', hasPrediction
          ? JSON.stringify({ ...fields, nextPrompt: { cover: 'missing', text: predicted } }) : args), call('premature-outline', 'plan_save')]))
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c',
        mode: 'build', prompt, predictNextPrompt: true })
      if (hasPrediction) expect(events().at(-1)).toMatchObject({ nextPrompt: predicted })
      else expect(events().at(-1)).not.toHaveProperty('nextPrompt')
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(save.execute).toHaveBeenCalledOnce()
      expect(outline.execute).not.toHaveBeenCalled()
      expect(events().find(event => event.type === 'tool.call' && event.callId === 'guessed-save')).toBeUndefined()
      expect(events().filter(event => event.type === 'text.final')).toEqual([
        expect.objectContaining({ type: 'text.final', afterTools: true,
          text: `已保存《${title}》的作品信息。\n\n**简介**\n\n${fields.summary}\n\n**标签** 都市\n\n要不要先设置一下作品封面，还是直接开始写大纲？` }),
      ])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } finally {
      novels.mockImplementation(previousNovel)
      messages.mockImplementation(previousMessages)
    }
  })

  it('finishes legacy setup when the confirmed title and remaining metadata are saved in the same tool batch', async () => {
    const { prisma } = await import('../../api/lib/prisma.js')
    const { waitForQuestionAnswer } = await import('../../api/lib/agent/permissions.js')
    const { askUserTool } = await import('../../api/lib/agent/tools/interact-tools.js')
    const { novelRenameTool, novelUpdateMetaTool } = await import('../../api/lib/agent/tools/novel-tools.js')
    const prompt = '帮我创建一部末日生存类型的小说'
    mocks.currentOriginal = { prompt, taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt,
      novelInitializationProtocol: 2, novelInitializationTarget: 'empty' }) }
    const title = '漫长的停电', summary = '旧城区的幸存者互助求生。', tags = ['都市']
    const novel = { title: '未命名作品', displayTitle: null as string | null, summary: BOOTSTRAP_NOVEL_SUMMARY,
      tagNames: [] as string[], chapterCount: 0, wordCount: 0 }
    const novels = vi.mocked(prisma.novel.findFirst), previousNovel = novels.getMockImplementation()!
    const updates = vi.mocked(prisma.novel.update)
    const messages = vi.mocked(prisma.agentMessage.findMany), previousMessages = messages.getMockImplementation()!
    const outline = tool('plan_save', async () => { throw new Error('Wait for the next author request before writing an outline') }, false)
    mocks.tools = [askUserTool, novelRenameTool, novelUpdateMetaTool, outline]
    novels.mockImplementation(async input => {
      const owned = await previousNovel(input)
      return owned && { ...owned, ...novel }
    })
    updates.mockImplementation(async input => {
      for (const [key, value] of Object.entries(input.data)) if (value !== undefined) Object.assign(novel, { [key]: value })
      return novel as Awaited<ReturnType<typeof prisma.novel.update>>
    })
    messages.mockImplementation(async input => {
      const filter = input?.where?.runId
      if (input?.where?.role !== 'assistant' || !filter || typeof filter === 'string') return previousMessages(input)
      const writes = mocks.persist.mock.calls as unknown as Array<[{ create?: { runId: string; role: string; parts: AgentMessagePart[] } }]>
      return writes.flatMap(([{ create }]) => create?.role === 'assistant' && Array.isArray(filter.in) && filter.in.includes(create.runId)
        ? [{ parts: create.parts }] : []) as Awaited<ReturnType<typeof prisma.agentMessage.findMany>>
    })
    vi.mocked(waitForQuestionAnswer).mockResolvedValueOnce({ answer: '长期断电', timedOut: false })
    const progress = '我会先整理已经确认的方向。'
    const recap = `已保存《${title}》的作品信息。\n\n**简介**\n\n${summary}\n\n**标签** 都市\n\n要不要先设置一下作品封面，还是直接开始写大纲？`
    try {
      queue(response('', [call('invalid-save', 'novel_update_meta', JSON.stringify({ title: '', summary, tags })),
        call('save-before-direction', 'novel_update_meta', JSON.stringify({ title, summary, tags })),
        call('direction', 'ask_user', JSON.stringify({ purpose: 'novel_direction',
        question: '你想写哪一种末日？', options: [{ label: '长期断电' }, { label: '冰期' }] }))]),
      response(progress, [call('rename', 'novel_rename', JSON.stringify({ title })),
        call('metadata', 'novel_update_meta', JSON.stringify({ summary, tags })), call('premature-outline', 'plan_save')]))
      await run(prompt)
      expect(events().find(event => event.type === 'tool.result' && event.callId === 'invalid-save'))
        .toMatchObject({ ok: false, failureCode: 'TOOL_SCHEMA_INVALID' })
      expect(events().find(event => event.type === 'tool.result' && event.callId === 'save-before-direction'))
        .toMatchObject({ ok: false, failureCode: 'NOVEL_DIRECTION_REQUIRED' })
      expect(waitForQuestionAnswer).toHaveBeenCalledOnce()
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(updates.mock.calls.map(([input]) => input)).toEqual([
        { where: { id: 'novel' }, data: { title, displayTitle: title } },
        { where: { id: 'novel' }, data: { summary, tagNames: tags } },
      ])
      expect(outline.execute).not.toHaveBeenCalled()
      expect(events().filter(event => event.type === 'text.final')).toEqual([
        expect.objectContaining({ text: progress }),
        expect.objectContaining({ afterTools: true, text: recap }),
      ])
      expect(events().findIndex(event => event.type === 'text.final' && event.afterTools))
        .toBeGreaterThan(events().findIndex(event => event.type === 'tool.result' && event.callId === 'metadata' && event.ok))
      const saved = (mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>)
        .map(([entry]) => entry.create?.parts).find(parts => parts?.some(part => part.type === 'text' && part.text === recap))
      expect(saved).toMatchObject([
        { type: 'text', text: progress },
        { type: 'tool-call', callId: 'rename', status: 'success' },
        { type: 'tool-call', callId: 'metadata', status: 'success' },
        { type: 'text', text: recap, afterTools: true },
      ])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } finally {
      novels.mockImplementation(previousNovel)
      updates.mockReset()
      messages.mockImplementation(previousMessages)
    }
  })

  it('ends incomplete novel setup without repeating the same completion reminder', async () => {
    const { prisma } = await import('../../api/lib/prisma.js')
    const prompt = '帮我创建一部末日生存类型的小说'
    mocks.currentOriginal = { prompt, taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt,
      novelInitializationProtocol: 2, novelInitializationTarget: 'empty' }) }
    const novels = vi.mocked(prisma.novel.findFirst), previous = novels.getMockImplementation()!
    novels.mockImplementation(async input => {
      const novel = await previous(input)
      return novel ? { ...novel, title: '未命名作品', displayTitle: null, summary: '', tagNames: [] } : null
    })
    try {
      const incomplete = response('已经全部保存完毕。')
      queue(incomplete, incomplete)
      await run(prompt)
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(events().filter(event => event.type === 'text.final' && event.text)).toEqual([
        expect.objectContaining({ text: expect.stringContaining('书名、简介、标签没有保存') }),
      ])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
      expect(mocks.runs.get('run')).toMatchObject({ status: 'failed' })
    } finally {
      novels.mockImplementation(previous)
    }
  })
  it('ends legacy novel setup on a real metadata authority denial without another paid turn or sibling write', async () => {
    const { prisma } = await import('../../api/lib/prisma.js')
    const { novelUpdateMetaTool } = await import('../../api/lib/agent/tools/novel-tools.js')
    const prompt = '帮我创建一部末日生存类型的小说'
    mocks.currentOriginal = { prompt, taskSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', prompt,
      novelInitializationProtocol: 2, novelInitializationTarget: 'empty' }) }
    const novel = { title: '已有作品', displayTitle: '已有作品', summary: '作者已经保存的简介', tagNames: ['都市'], chapterCount: 0, wordCount: 0 }
    const novels = vi.mocked(prisma.novel.findFirst), previous = novels.getMockImplementation()!
    novels.mockImplementation(async input => {
      const owned = await previous(input)
      return owned && { ...owned, ...novel }
    })
    const outline = tool('plan_save', async () => { throw new Error('A blocked setup must not start an outline') }, false)
    mocks.tools = [novelUpdateMetaTool, outline]
    const args = JSON.stringify({ title: '漫长的停电', summary: '旧城区的幸存者互助求生。', tags: ['都市'] })
    try {
      queue(response('', [call('failed-save', 'novel_update_meta', args), call('premature-outline', 'plan_save')], 31),
        response('', [call('repeated-save', 'novel_update_meta', args)], 43))
      await run(prompt)
      expect(mocks.chat).toHaveBeenCalledOnce()
      expect(prisma.novel.update).not.toHaveBeenCalled()
      expect(outline.execute).not.toHaveBeenCalled()
      expect(events().find(event => event.type === 'tool.result' && event.callId === 'failed-save'))
        .toMatchObject({ ok: false, failureCode: 'NOVEL_SETUP_AUTHORITY_REQUIRED' })
      expect(events().filter(event => event.type === 'text.final' && event.text)).toEqual([
        expect.objectContaining({ afterTools: true, text: expect.stringContaining('缺少修改这些作品信息的授权') }),
      ])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
      expect(mocks.runs.get('run')).toMatchObject({ status: 'failed', currentTurn: 1, usage: { totalTokens: 31 } })
      const writes = mocks.persist.mock.calls as unknown as Array<[{ create?: { parts?: AgentMessagePart[] } }]>
      expect(writes.flatMap(([entry]) => entry.create?.parts ?? [])).toContainEqual(
        expect.objectContaining({ type: 'tool-call', callId: 'failed-save', status: 'failed' }),
      )
    } finally {
      novels.mockImplementation(previous)
    }
  })
  function answerTool(answer: string) {
    return tool('ask_user', async () => ({ output: `作者的回答：${answer}`, display: { kind: 'question', question: '如何处理剩余工作？', options: [{ label: '继续' }, { label: '结束' }], answer } }))
  }
  it('honors the real author answer, skips the same-batch write, and does not fake an unfinished outcome', async () => {
    const write = tool('chapter_write', async () => ({ output: '不应执行' }), false)
    mocks.tools = [answerTool('待办为啥变成六条了？不都完成了吗？全部标注完成，然后结束'), write]
    queue(response('', [call('answer', 'ask_user'), call('write', 'chapter_write')]))
    await run('写下一章')
    expect(write.execute).not.toHaveBeenCalled()
    expect(mocks.chat).toHaveBeenCalledTimes(1)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'cancelled', authorEnded: { fulfilled: false } })
    expect(mocks.update.mock.calls.at(-1)?.[0].data.usage).toMatchObject({ authorEnded: { fulfilled: false } })
  })
  it('finishes a verified next chapter successfully when the author ends the remaining work', async () => {
    mocks.committedChapter.mockResolvedValue(true)
    mocks.tools = [answerTool('现在结束任务')]
    queue(response('', [call('answer', 'ask_user')]))
    await run('写下一章')
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', authorEnded: { fulfilled: true } })
    expect(mocks.chat).toHaveBeenCalledTimes(1)
  })
  it.each(['不要结束，继续检查', '写完后结束', '如果已经完成就结束', '结束任务（不是现在）'])('does not treat a conditional or negated answer as immediate termination: %s', async answer => {
    mocks.tools = [answerTool(answer)]
    queue(response('', [call('answer', 'ask_user')]), response('已完成检查。'))
    await run()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(events().at(-1)).not.toHaveProperty('authorEnded')
  })
  it('recognizes a selected ending option with its exact persisted label and detail', async () => {
    mocks.tools = [tool('ask_user', async () => ({ output: '作者的回答已保存', display: {
      kind: 'question', question: '下一步？', options: [{ label: '先结束本任务', detail: '本任务到此交付，保留已写内容' }],
      answer: '先结束本任务（本任务到此交付，保留已写内容）',
    } }))]
    queue(response('', [call('answer', 'ask_user')]))
    await run('写下一章')
    expect(mocks.chat).toHaveBeenCalledTimes(1)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'cancelled', authorEnded: { fulfilled: false } })
  })
  it('does not resume an author-ended task from a typed continuation', async () => {
    mocks.previous.mockResolvedValueOnce({ id: 'previous', usage: { authorEnded: { fulfilled: false } }, runtimeProtocolVersion: 0, taskRootId: null } as never)
    await run('继续')
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'cancelled', authorEnded: { fulfilled: false } })
  })
  it('cancelled todos cannot stand in for missing next-chapter evidence', async () => {
    mocks.tools.push(tool('todo_write', async () => ({ output: '已撤销', display: { kind: 'todoList', items: [{ content: '写下一章', status: 'cancelled', reason: '不再执行' }] } })))
    queue(response('', [call('todo', 'todo_write')]), ...Array.from({ length: 5 }, () => response('任务已结束。')))
    await run('写下一章')
    expect(mocks.chat).toHaveBeenCalledTimes(7)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(60)
    expect(await mocks.committedChapter()).toBe(false)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'todo', ok: true }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })
  it('does not accept model prose as author cancellation', async () => {
    queue(...Array.from({ length: 5 }, () => response('作者要求结束，本任务已结束。')))
    await run('写下一章')
    expect(mocks.chat).toHaveBeenCalledTimes(6)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(50)
    expect(events().filter(event => event.type === 'tool.result')).toEqual([])
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(events().at(-1)).not.toHaveProperty('authorEnded')
  })
  it('updates an obsolete existing item through a real cancellation instead of silently ignoring its pending state', async () => {
    mocks.committedChapter.mockResolvedValue(true)
    const pending: AgentTodoItem = { id: 'obsolete', content: '检查上一章', status: 'pending' }
    const cancelled: AgentTodoItem = { ...pending, status: 'cancelled', reason: '不属于本次下一章交付' }
    const todo = tool('todo_write', async (_ctx, args) => ({ output: '原清单真实状态已保存',
      display: { kind: 'todoList', items: (args as { items: AgentTodoItem[] }).items } }))
    mocks.tools.push(todo)
    queue(response('', [call('todo', 'todo_write', JSON.stringify({ items: [pending] }))]), response('新章正文及终态已提交。'),
      response('', [call('cancel-obsolete', 'todo_write', JSON.stringify({ items: [cancelled] }))]), response('新章已完成。'))
    await run('写下一章')
    expect(todo.execute).toHaveBeenCalledTimes(2)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'cancel-obsolete', ok: true,
      display: { kind: 'todoList', items: [cancelled] } }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.chat).toHaveBeenCalledTimes(4)
  })
})

describe('P0 rejected edits and unchanged chapter rereads', () => {
  it('bounds the same rejection across changed arguments and writer tools even with intervening reads', async () => {
    const denied = async (): Promise<ToolResult> => { throw new DataAccessError(409, 'REVIEW_MERGED_REVISION_REQUIRED', '留置意见编号无效') }
    const edit = tool('chapter_edit_range', denied, false), write = tool('chapter_write', denied, false)
    let reads = 0
    const read = tool('chapter_read', async () => ({ output: '真实但尚未解决拒绝的新读取' + ++reads,
      observedChapterRange: { targetId: 'c', contentHash: 'a'.repeat(64), start: 0, end: reads * 10 } }))
    mocks.tools = [edit, write, read]
    queue(response('', [call('fail-1', edit.name, '{"chapterId":"c","oldText":"甲"}')]),
      response('', [call('read-1', read.name, '{"chapterId":"c","limit":10}')]),
      response('', [call('fail-2', write.name, '{"chapterId":"c","content":"新正文"}')]),
      response('', [call('read-2', read.name, '{"chapterId":"c","limit":20}')]),
      response('', [call('fail-3', edit.name, '{"chapterId":"c","oldText":"不同原文"}')]), response('改写目标受限，保留正文。'))
    await run('修改本章')
    expect(edit.execute).toHaveBeenCalledTimes(2)
    expect(write.execute).toHaveBeenCalledOnce()
    expect(read.execute).toHaveBeenCalledTimes(2)
    expect(mocks.chat).toHaveBeenCalledTimes(6)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.chapters[0].content).toBe('当前章节正文')
    expect(events().filter(event => event.type === 'tool.result' && !event.ok)).toHaveLength(3)
    expect(events().filter(event => event.type === 'tool.result' && !event.ok).every(event => event.type === 'tool.result' && event.failureCode === 'REVIEW_MERGED_REVISION_REQUIRED')).toBe(true)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 60 })
  })

  it('does not let changing read lengths after a full chapter observation reset stagnation', async () => {
    const read = tool('chapter_read', async () => ({ output: 'unused' }))
    vi.mocked(read.execute).mockImplementation(async (_ctx, raw) => {
      const end = (raw as { limit: number }).limit
      return { output: '正文切片 0-' + end, observedChapterRange: { targetId: 'c', contentHash: 'b'.repeat(64), start: 0, end } }
    })
    mocks.tools = [read]
    for (const [index, limit] of [881, 50, 10, 20, 100].entries()) queue(response('', [call('read-' + index, read.name, JSON.stringify({ chapterId: 'c', limit }))]))
    await run('读取当前章节')
    expect(read.execute).toHaveBeenCalledTimes(5)
    expect(mocks.chat).toHaveBeenCalledTimes(6)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(50)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { readProgress: 1, stagnantBatches: 4 } })
  })
})


describe('confirmed review request failures', () => {
  it.each(['missing', 'late-writing', 'late-review-only'] as const)('rechecks the required original after an independent count: %s', async scenario => {
    const prompt = scenario === 'late-review-only' ? '必须复查本章质量，再说明检查结果。' : '请续写渡口的情节。必须复查后才交付。'
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    mocks.currentOriginal = { prompt, taskSpec: { ...spec, intent: scenario === 'late-review-only' ? 'review' : 'write' } }
    const pending = { callId: 'required', toolName: 'quality_analyze', chapterId: 'c', revision: 3, compilationId: 'comp' }
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => {
      Object.assign(beginTextRequest('required-critic').record, { status: 'unknown', billingKnown: false })
      return { output: '原检查已登记。' }
    })
    const count = tool('chapter_list_summaries', async () => {
      if (scenario !== 'missing') {
        mocks.completedRequests.mockResolvedValue([pending])
        mocks.committedChapter.mockResolvedValue(true)
      }
      return { output: '《渡口》已保存 316 字。' }
    })
    mocks.tools = [critic, count]
    queue(response('', [call('required', critic.name, '{"chapterId":"c"}'), call('count', count.name, '{}')]), response('原检查已返回。'))
    await run(prompt)
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(count.execute).toHaveBeenCalledOnce()
    expect(mocks.completedRequests).toHaveBeenLastCalledWith(expect.anything(), { userId: 'user', novelId: 'novel', runId: 'run' }, [pending], ['required-critic'])
    if (scenario !== 'missing') {
      expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
      expect(events().some(event => event.type === 'run.paused')).toBe(false)
      return
    }
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'review_retry_decision' })
    expect(mocks.runs.get('run')?.outputSummary).toContain('重新发起检查可能产生费用')
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toMatchObject([{ callId: 'required' }])
  })
  it.each(['missing', 'returned-at-finalization'] as const)('delivers the saved chapter after an independent word count: %s', async scenario => {
    const prompt = '请读一下开场，再续写两人在渡口相遇的情节'
    const pending = { compilationId: 'comp', chapterId: 'c', revision: 3, toolName: 'quality_analyze', callId: 'critic' }
    const text = '已保存《渡口》。\n\n质量检查未返回。'
    const proof = { version: 3, targetRunId: 'run', sourceRunId: 'run', taskId: 'task', calls: [{ ...pending, sourceId: 'event-2' }],
      chapters: [{ id: 'c', title: '渡口', revision: 3, contentHash: 'a'.repeat(64) }], text,
      outcome: { kind: 'delivered_with_limitations', summary: '质量检查未返回。' } }
    mocks.limitedDelivery.mockResolvedValue(proof)
    if (scenario === 'returned-at-finalization') mocks.assertLimitedDelivery.mockImplementationOnce(async () => {
      mocks.completedRequests.mockResolvedValue([pending])
      mocks.committedChapter.mockResolvedValue(true)
      throw new DataAccessError(409, 'WRITING_DELIVERY_STALE', '原检查结果已返回')
    })
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => {
      Object.assign(beginTextRequest('uncertain-fee').record, { status: 'unknown', billingKnown: false })
      throw new Error('synthetic missing result')
    })
    const count = tool('chapter_list_summaries', async () => ({ output: '《渡口》已保存 316 字。' }))
    mocks.tools = [critic, count]
    queue(response('', [call('critic', critic.name, '{"chapterId":"c"}'), call('count', count.name, '{}')]), response('已保存。'))
    await run(prompt)
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(count.execute).toHaveBeenCalledOnce()
    expect(mocks.assertLimitedDelivery).toHaveBeenCalledWith(expect.anything(), expect.anything(), proof)
    if (scenario === 'returned-at-finalization') {
      expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
      expect(events()).not.toContainEqual(expect.objectContaining({ type: 'text.final', text }))
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
      expect(events().at(-1)).not.toHaveProperty('outcome')
      return
    }
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'text.final', text }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', outcome: proof.outcome })
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toEqual([pending])
  })
  it('preserves the interrupted review identity when the author stops after billing and before report save', async () => {
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => {
      Object.assign(beginTextRequest('paid-before-stop').record, { status: 'terminal', billingKnown: true })
      const active = (await import('../../api/lib/agent/active-runs.js')).getActiveRun('run')!
      active.controller.abort()
      active.controller.signal.throwIfAborted()
      return { output: '未保存' }
    })
    mocks.tools = [critic]
    queue(response('', [call('stopped-before-report', critic.name, '{"chapterId":"c","compilationId":"comp"}')]))
    await run('回读本章末段')
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toMatchObject([{ callId: 'stopped-before-report' }])
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'user_stop' })
  })

  it.each(['ready', 'late', 'missing', 'stop', 'owner-replaced'] as const)('checks a live successful report against its committed receipt before pausing: %s', async scenario => {
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'complete'))
    const pending = { callId: 'late', toolName: 'quality_analyze' as const, chapterId: 'c', revision: 3, compilationId: 'comp' }
    const available = scenario === 'ready' || scenario === 'late'
    mocks.completedRequests.mockResolvedValue(available ? [pending] : [])
    if (scenario === 'late') mocks.completedRequests.mockResolvedValueOnce([])
    if (scenario === 'owner-replaced') mocks.completedRequests.mockImplementationOnce(async () => {
      const owner = mocks.runEvents.find(event => event.type === 'run.started')!
      mocks.runEvents.push({ ...owner, seq: 100, payload: { ...owner.payload, seq: 100 } })
      return []
    })
    if (scenario === 'stop') mocks.completedRequests.mockImplementationOnce(async () => {
      const active = (await import('../../api/lib/agent/active-runs.js')).getActiveRun('run')!
      setTimeout(() => active.controller.abort(), 10)
      return []
    })
    const critic = tool('quality_analyze', async () => {
      Object.assign(beginTextRequest('late-usage').record, { status: 'unknown', billingKnown: false })
      return { output: '报告已另行保存。' }
    })
    const reader = tool('chapter_read', async () => ({ output: '已回读正文。' }))
    mocks.tools = [critic, reader]
    queue(response('', [call('late', critic.name, '{"chapterId":"c","compilationId":"comp"}')]),
      response('', [call('next', reader.name, '{"chapterId":"c"}')]), response('已回读本章末段。'))
    await run('回读本章末段')
    expect(mocks.completedRequests).toHaveBeenCalledWith(expect.anything(), { userId: 'user', novelId: 'novel', runId: 'run' }, [pending], ['late-usage'])
    expect(mocks.completedRequests).toHaveBeenCalledTimes(scenario === 'late' ? 2 : scenario === 'missing' ? 4 : 1)
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(reader.execute).toHaveBeenCalledTimes(available ? 1 : 0)
    if (scenario === 'owner-replaced') {
      expect(mocks.runs.get('run')).toMatchObject({ status: 'running' })
      expect(events().some(event => event.type === 'run.paused' || event.type === 'run.finished')).toBe(false)
      return
    }
    expect(events().at(-1)).toMatchObject(available ? { type: 'run.finished', status: 'succeeded' } : { type: 'run.paused', reason: scenario === 'stop' ? 'user_stop' : 'review_receipt_pending' })
  })

  it('does not wait for a reviewer receipt after a local exception before the reviewer starts', async () => {
    const critic = tool('quality_analyze', async () => ({ output: '未执行' }))
    const outcome = await handleToolCall(call('review-preflight', critic.name), [critic], context(), { emit: mocks.emit }, 'message', 'run',
      undefined, async () => { throw new Error('local preflight failed') })
    expect(critic.execute).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ failureCode: 'UNEXPECTED_TOOL_ERROR', unresolvedTextRequest: false, part: { status: 'failed' } })
  })

  it.each(['terminal', 'unknown', 'untraced'] as const)('continues a live task after a local critic exception only when the request has finished: %s', async state => {
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => {
      if (state !== 'untraced') Object.assign(beginTextRequest('critic-usage').record, { status: state, billingKnown: state === 'terminal' })
      throw new Error('synthetic local report processing failure')
    })
    const reader = tool('chapter_read', async () => ({ output: '已回读本章末段。' }))
    mocks.tools = [critic, reader]
    queue(response('', [call('critic', critic.name, '{"chapterId":"c","compilationId":"comp"}')]),
      response('', [call('retry-same-critic', critic.name, '{"chapterId":"c"}'), call('read-next', reader.name, '{"chapterId":"c"}')]),
      response('已回读本章末段，末句照应了开头。'))
    await run('回读当前章节末段，说明它与开头的呼应')
    expect(critic.execute).toHaveBeenCalledOnce()
    const result = events().find(event => event.type === 'tool.result' && event.callId === 'critic')
    expect(result).toMatchObject({ ok: false, failureCode: 'UNEXPECTED_TOOL_ERROR' })
    if (state === 'terminal') {
      expect(result).toMatchObject({ reviewRequestFinished: { chapterId: 'c', revision: 3, usageIds: ['critic-usage'] } })
      expect(reader.execute).toHaveBeenCalledOnce()
      expect(mocks.runs.get('run')?.usage.checkpoint.reviewAttempts).toContain('local-result-unavailable:quality_analyze:c:3')
      expect(events().some(event => event.type === 'tool.call' && event.callId === 'retry-same-critic')).toBe(false)
      expect(events().some(event => event.type === 'run.paused' || event.type === 'error')).toBe(false)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } else {
      expect(reader.execute).not.toHaveBeenCalled()
      expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'review_receipt_pending' })
    }
  })

  it('keeps a known failed automatic continuity repair local and executes the authorized writer in the same batch', async () => {
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'complete'))
    const critic = tool('continuity_validate', async () => {
      Object.assign(beginTextRequest('settled-repair').record, { status: 'terminal', billingKnown: true })
      return { outcome: 'failed', failureCode: 'CONTINUITY_REPAIR_FAILED', reviewCompleted: true,
        reviewOutcome: 'decision_required', output: '报告已保存；原自动补丁未应用。' }
    })
    const writer = tool('chapter_edit_range', async () => ({ output: '原授权局部修改已保存。' }), false)
    mocks.tools = [critic, writer]
    queue(response('', [call('known-repair-failure', critic.name, '{"compilationId":"comp"}'),
      call('authorized-local-edit', writer.name, '{"chapterId":"c","oldText":"原文","newText":"修订"}')]), response('剩余检查尚未完成。'))
    await run('写下一章')
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(writer.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'known-repair-failure', ok: false,
      failureCode: 'CONTINUITY_REPAIR_FAILED' }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'authorized-local-edit', ok: true }))
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews).toBeUndefined()
    expect(events().some(event => event.type === 'run.paused')).toBe(false)
  })

  it.each(['decision_required', 'evidence_repair_required', 'provider_unresolved', 'provider_failed', 'stale'] as const)(
    'preserves failed %s classification and decision feedback without changing execution status', async reviewOutcome => {
      const feedback = { key: 'a'.repeat(64), taskId: 'task', userId: 'user', novelId: 'novel', chapterId: 'c', orderIndex: 1,
        compilationId: 'comp', revision: 3, contentHash: 'b'.repeat(64) }
      const critic = tool('continuity_validate', async () => ({ output: 'The original verdict and report remain unchanged.', outcome: 'failed',
        failureCode: 'TERMINAL_STATE_REVIEW_REQUIRED', reviewOutcome, reviewDecisionFeedback: feedback, reviewCompleted: reviewOutcome === 'decision_required' }))
      const outcome = await handleToolCall(call('classified', critic.name), [critic], context(), { emit: mocks.emit }, 'message', 'run')
      expect(outcome).toMatchObject({ reviewOutcome, reviewDecisionFeedback: feedback, part: { status: 'failed' },
        failureCode: 'TERMINAL_STATE_REVIEW_REQUIRED', unresolvedTextRequest: reviewOutcome === 'provider_unresolved' })
      expect(outcome.part).not.toHaveProperty('reviewOutcome')
      expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', ok: false, failureCode: 'TERMINAL_STATE_REVIEW_REQUIRED' }))
      expect(events().find(event => event.type === 'tool.result')).not.toHaveProperty('reviewOutcome')
      expect(critic.execute).toHaveBeenCalledOnce(); expect(mocks.chat).not.toHaveBeenCalled()
    })
  it.each(['continuity_validate', 'chapter_bridge_commit', 'quality_analyze'] as const)('keeps %s execution binary while retaining internal report data', async name => {
    const critic = tool(name, async () => ({ output: 'A complete result with independent opinions.', reviewOutcome: 'decision_required', reviewCompleted: true }))
    const outcome = await handleToolCall(call('complete-report', critic.name), [critic], context(), { emit: mocks.emit }, 'message', 'run')
    expect(outcome).toMatchObject({ reviewOutcome: 'decision_required', reviewCompleted: true, part: { status: 'success' } })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', ok: true }))
    if (name === 'quality_analyze') {
      expect(outcome.part).toHaveProperty('reviewOutcome', 'decision_required')
      expect(events().find(event => event.type === 'tool.result')).toHaveProperty('reviewOutcome', 'decision_required')
    } else {
      expect(outcome.part).not.toHaveProperty('reviewOutcome')
      expect(events().find(event => event.type === 'tool.result')).not.toHaveProperty('reviewOutcome')
    }
  })
  it.each(['terminal', 'unknown'] as const)('%s preserves request truth and executes independent work in the same batch', async status => {
    mocks.chat.mockImplementation(async () => response('检查尚未完成，原文保留。'))
    mocks.chapters[0].revision = 3
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
    const critic = tool('quality_analyze', async () => {
      const { record } = beginTextRequest('request-usage')
      record.status = status
      record.billingKnown = status === 'terminal'
      if (status === 'unknown') return { output: '旧工具局部回执不能覆盖实际未知链', outcome: 'failed', failureCode: 'QUALITY_REPORT_SAVE_FAILED',
        reviewRequestFinished: { version: 1, chapterId: 'c', revision: 3, contentHash: 'a'.repeat(64) } }
      mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'incomplete'))
      throw new DataAccessError(502, 'AI_PROVIDER_OUTPUT_LIMIT', 'length')
    })
    const independent = tool('chapter_read', async () => ({ output: '独立读取完成' }))
    mocks.tools = [critic, independent]
    queue(response('', [call('failed-review', critic.name, '{"chapterId":"c","compilationId":"comp"}'), call('independent-read', independent.name)]), response('正文保留，检查尚未完成。'))
    await run('检查当前章节并说明报告结果')
    expect(independent.execute).toHaveBeenCalledOnce()
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(events().at(-1)).toMatchObject(status === 'unknown' ? { type: 'run.paused' } : { type: 'run.finished', status: 'succeeded' })
    const result = events().find(event => event.type === 'tool.result' && event.callId === 'failed-review')
    const checkpoint = (mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews?: unknown[] } }).checkpoint
    if (status === 'terminal') {
      expect(result).toMatchObject({ reviewRequestFinished: { chapterId: 'c', revision: 3, usageIds: ['request-usage'] } })
      expect(checkpoint.pendingReviews).toBeUndefined()
    } else {
      expect(result).not.toHaveProperty('reviewRequestFinished')
      expect(checkpoint.pendingReviews).toHaveLength(1)
    }
  })
})


it('retains a failed admission-bound report and its actual ended request without replaying or refunding its attempt', async () => {
  mocks.chapters[0].revision = 3
  mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing'))
  const critic = tool('quality_analyze', async () => {
    const { record } = beginTextRequest('new-usage')
    record.status = 'terminal'
    record.billingKnown = true
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'incomplete'))
    throw new DataAccessError(502, 'AI_PROVIDER_EMPTY_RESPONSE', 'empty')
  })
  mocks.tools = [critic]
  // A genuine resume uses the same task spec; its old request reconciliation is
  // independently authenticated by the PG reader suite.
  seedAdmission('检查当前章节并说明报告结果', 'c')
  const stored = structuredClone(mocks.runs.get('run')!)
  mocks.update.mockResolvedValueOnce(stored as never)
  mocks.requestRecovery.mockResolvedValue([{ compilationId: 'comp', chapterId: 'c', revision: 3,
    toolName: 'quality_analyze', callId: 'old-review', reconciliation: { status: 'terminal_failed_billing_known',
      sourceRunId: 'run', sourceResultId: 'old-result', sourceReportId: null, usageIds: ['old-usage'],
      admissionId: 'author-continue:new', currentRevision: 3, currentContentHash: 'a'.repeat(64) } }])
  queue(response('', [call('new-review', critic.name, '{"chapterId":"c","compilationId":"comp"}')]), response('检查未完成，保留正文。'))
  await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '检查当前章节并说明报告结果', resume: true })
  expect(critic.execute).toHaveBeenCalledOnce()
  expect(mocks.chat).toHaveBeenCalledTimes(2)
  expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { reviewAttempts: expect.arrayContaining(['comp:c:3:quality_analyze']) } })
})


it.each([
  ['QUALITY_REPORT_INCOMPLETE', false, false],
  ['QUALITY_EVIDENCE_UNLOCATED', false, false],
  ['QUALITY_REPORT_INCOMPLETE', true, false],
  ['QUALITY_REPORT_INCOMPLETE', false, true],
  ['QUALITY_EVIDENCE_UNLOCATED', false, true],
  ['QUALITY_REPORT_INCOMPLETE', true, true],
] as const)('local %s reviewCompleted=%s billingKnown=%s cannot conceal unresolved text requests', async (failureCode, reviewCompleted, billingKnown) => {
  mocks.chapters[0].revision = 3
  mocks.reviewReadiness.mockImplementation(async () => readiness('complete', 'missing', mocks.chapters[0].revision))
  const critic = tool('quality_analyze', async () => {
    const { record } = beginTextRequest('local-response-usage')
    record.status = 'terminal'
    record.billingKnown = billingKnown
    if (billingKnown) mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'incomplete', mocks.chapters[0].revision))
    return { outcome: 'failed', failureCode, reviewCompleted, output: '报告尚未完成' }
  })
  const reader = tool('chapter_read', async () => {
    // A concurrent author edit creates a new body version; it does not settle
    // the original request or grant another provider dispatch.
    mocks.chapters[0].revision = 4
    mocks.chapters[0].content = '作者更新后的正文'
    return { output: '读取当前正文' }
  })
  mocks.tools = [critic, reader]
  queue(response('', [call('local-failure', critic.name, '{"chapterId":"c","compilationId":"comp"}'),
    ...(!billingKnown ? [call('read-new-body', reader.name), call('repeat-new-version', critic.name, '{"chapterId":"c"}')] : [])]), response('检查未完成，正文保留。'))
  await run('写下一章')
  expect(critic.execute).toHaveBeenCalledOnce()
  const checkpoint = (mocks.runs.get('run')?.usage as { checkpoint: { pendingReviews?: unknown[] } }).checkpoint
  if (billingKnown) expect(checkpoint.pendingReviews).toBeUndefined()
  else {
    expect(mocks.chapters[0].revision).toBe(4)
    expect(checkpoint.pendingReviews).toEqual([{ compilationId: 'comp', chapterId: 'c', revision: 3,
      toolName: 'quality_analyze', callId: 'local-failure' }])
    expect(events().filter(event => event.type === 'tool.result' && event.callId === 'local-failure')[0]).not.toHaveProperty('reviewRequestFinished')
  }
})


it.each([true, false])('checks the actual r4 source despite an ended historical r3 format restriction; old reconciliation available: %s', async proved => {
  mocks.chapters[0].revision = 4
  mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing', 4))
  const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
    activeExecutionMs: 100, stagnantBatches: 4, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
    writeProgress: 3, writeBaseline: 0, readProgress: 3, readBaseline: 0, progressSignatures: [],
    reviewAttempts: ['comp:c:3:quality_analyze'],
    toolRestrictions: ['comp', 'c'].map(target => ({ action: 'quality_analyze', target, code: 'QUALITY_REPORT_INCOMPLETE', reason: 'r3格式恢复已结束但报告无效' })) }
  mocks.update.mockResolvedValueOnce({ taskSpec: null, currentTurn: 18, startedAt: new Date(checkpoint.runStartedAt),
    usage: { promptTokens: 1000, completionTokens: 100, totalTokens: 1100, checkpoint } })
  if (proved) mocks.requestRecovery.mockResolvedValue([{ compilationId: 'comp', chapterId: 'c', revision: 3,
    toolName: 'quality_analyze', callId: 'old-review', changedReviewInput: { chapterId: 'c', revision: 3 },
    reconciliation: { status: 'terminal_failed_billing_known', sourceRunId: 'run', sourceResultId: 'old-result',
      sourceReportId: null, usageIds: ['primary', 'format'], admissionId: 'author-continue:new', currentRevision: 4, currentContentHash: 'a'.repeat(64) } }])
  const critic = tool('quality_analyze', async () => { mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'complete', 4)); return { output: 'r4检查完成' } })
  mocks.tools = [critic]
  queue(response('', [call('r4-check', critic.name, '{"compilationId":"comp"}')]), response('本章检查已处理。'))
  await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '写下一章', resume: true })
  expect(critic.execute).toHaveBeenCalledOnce()
  expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'r4-check', ok: true }))
  expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
  expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { tokenBudget: 500,
    reviewAttempts: expect.arrayContaining(['comp:c:3:quality_analyze']),
    toolRestrictions: expect.arrayContaining([expect.objectContaining({ action: 'quality_analyze', target: 'comp',
      code: 'QUALITY_REPORT_INCOMPLETE' })]) } })
})

describe('independent persisted review phases with unresolved usage', () => {
  const prompt = '修改本章'
  it.each(['critic-unknown', 'correction-unknown', 'all-known'] as const)('real handler sees nested continuity billing: %s', async scenario => {
    const critic = tool('continuity_validate', async () => {
      await withTextRequestTrace(createTextRequestTrace(), async () => {
        Object.assign(beginTextRequest('nested-critic').record, { status: 'terminal', billingKnown: scenario !== 'critic-unknown' })
      })
      await withTextRequestTrace(createTextRequestTrace(), async () => {
        Object.assign(beginTextRequest('nested-correction').record, { status: 'terminal', billingKnown: scenario !== 'correction-unknown' })
      })
      return { outcome: 'failed', failureCode: 'CONTINUITY_EVIDENCE_UNLOCATED', output: '已收到完整响应，但引用不正确' }
    })
    const outcome = await handleToolCall(call('nested', critic.name, '{"chapterId":"c"}'), [critic], context(), { emit: mocks.emit }, 'message', 'run')
    expect(outcome.unresolvedTextRequest).toBe(scenario !== 'all-known')
    if (scenario === 'all-known') expect(outcome.reviewRequestFinished).toMatchObject({ usageIds: ['nested-critic', 'nested-correction'] })
    else expect(outcome.reviewRequestFinished).toBeUndefined()
  })
  it.each(['critic', 'correction'] as const)('full content with nested %s unknown usage keeps pending and does not buy another main turn', async unknownStage => {
    const f = saved(0)
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 2, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    let state = readiness('missing', 'complete', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => {
      for (const stage of ['critic', 'correction']) await withTextRequestTrace(createTextRequestTrace(), async () => {
        Object.assign(beginTextRequest(stage).record, { status: 'terminal', billingKnown: stage !== unknownStage })
      })
      state = readiness('complete', 'complete', 4)
      return { output: '完整报告已保存', reviewCompleted: true }
    })
    mocks.tools = [check]
    queue(response('', [call('nested-check', check.name, '{"compilationId":"comp"}')]), response('不应派发的后续主模型'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(check.execute).toHaveBeenCalledOnce(); expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { pendingReviews: [expect.objectContaining({ callId: 'nested-check' })] } })
    expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
  })
  it.each(['unknown', 'terminal'] as const)('AI_PROVIDER_ERROR %s guidance follows the real request trace', async status => {
    const critic = tool('quality_analyze', async () => {
      const record = beginTextRequest('real-traced-usage').record
      record.status = status; record.billingKnown = status === 'terminal'
      throw new DataAccessError(502, 'AI_PROVIDER_ERROR', 'synthetic provider failure')
    })
    const outcome = await handleToolCall(call('traced', critic.name, '{"chapterId":"c"}'), [critic], context(), { emit: mocks.emit }, 'message', 'run')
    if (status === 'unknown') {
      expect(outcome.observation).toContain('模型结果或用量尚未确认')
      expect(outcome.observation).not.toContain('最多重试一次')
      expect(outcome.unresolvedTextRequest).toBe(true)
      expect(outcome.reviewRequestFinished).toBeUndefined()
    } else {
      expect(outcome.observation).toContain('最多重试一次')
      expect(outcome.unresolvedTextRequest).toBe(false)
      expect(outcome.reviewRequestFinished).toMatchObject({ usageIds: ['real-traced-usage'] })
    }
  })
  function saved(stagnantBatches: number, pendingReviews: Array<{ compilationId: string; chapterId: string; revision: number; toolName: 'quality_analyze' | 'continuity_validate'; callId: string }> = []) {
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 1, chapterId: 'c' }], titleAndBodyOnly: false, repairAuthorized: false }
    mocks.currentOriginal = { prompt, taskSpec }
    mocks.chapters[0].revision = 4
    const contentHash = persistedContentHash(mocks.chapters[0].content)
    const oldSignature = 'review:' + JSON.stringify(['user', 'novel', taskSpec.id, 'c', 'a'.repeat(64), 'continuity'])
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 198341, stagnantBatches, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 3, readBaseline: 0, progressSignatures: [oldSignature],
      reviewAttempts: ['old-unconfirmed-attempt'], pendingReviews, inputProtocolRecovery: { protocol: 2, key: 'a'.repeat(64) } }
    const usage = { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint }
    return { taskSpec, contentHash, checkpoint, usage, signature: (phase: string) => 'review:' + JSON.stringify(['user', 'novel', taskSpec.id, 'c', contentHash, phase]),
      state: (phases: Array<'continuity' | 'quality' | 'decision' | 'terminal'>): ChapterReviewReadiness => ({ ...readiness('complete', 'complete', 4), continuityErrorCount: 4,
        progressEvidence: { taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c', orderIndex: 1, contentHash, phases } }) }
  }
  it.each(['retry', 'manual-stop', 'report-returned'] as const)('resumes the standalone continuity timeout and saves the next chapter: %s', async scenario => {
    const incidentPrompt = '回读第45章，然后写第46章并保存正文。'
    const pending = { compilationId: null, chapterId: 'c', revision: 4, toolName: 'continuity_validate' as const, callId: 'old-standalone-check' }
    const f = saved(0)
    const taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: incidentPrompt })
    mocks.currentOriginal = { prompt: incidentPrompt, taskSpec }
    const usage = { ...f.usage, checkpoint: { ...f.checkpoint, pendingReviews: [pending] } }
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 4, startedAt: new Date(f.checkpoint.runStartedAt), usage })
    if (scenario === 'report-returned') mocks.completedRequests.mockResolvedValue([pending])
    let savedBody = false
    const writer = tool('chapter_write', async () => {
      savedBody = true
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '第46章正文已保存。' }
    }, false)
    const read = tool('chapter_read', async () => ({ output: '第45章 r4 已读。' }))
    const critic = tool('continuity_validate', async () => { throw Error('原检查不得重发') })
    mocks.tools = [read, writer, critic]
    const proof = {
      version: 3, targetRunId: 'run', sourceRunId: 'run', taskId: taskSpec.id,
      calls: [{ ...pending, sourceId: 'old-event' }],
      chapters: [{ id: 'next', title: '第46章', revision: 1, contentHash: f.contentHash }],
      text: '第46章正文已保存。第45章衔接检查未返回。',
      outcome: { kind: 'delivered_with_limitations', summary: '第45章衔接检查未返回。' },
    }
    mocks.limitedDelivery.mockImplementation(async () => savedBody ? proof : null)
    queue(response('', [call('read45', read.name, '{"chapterId":"c"}')]),
      response('', [call('write46', writer.name, '{"chapterId":"next","content":"纸灯照见了归来的船。"}')]),
      response('第46章正文已保存。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c',
      mode: 'build', prompt: incidentPrompt, resume: true })
    expect({ written: savedBody, modelTurns: mocks.chat.mock.calls.length, end: events().at(-1)?.type })
      .toMatchObject({ written: true, end: 'run.finished' })
    expect(writer.execute).toHaveBeenCalledOnce()
    expect(critic.execute).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual(scenario === 'report-returned' ? [] : [pending])
  })
  it('continues ordinary decisions and commit when the paid revision is unavailable after report recovery', async () => {
    const f = saved(0)
    f.taskSpec.scope.continuityReportProtocol = 5
    const consumedFeedback = ['f'.repeat(64)]
    const usage = { ...f.usage, checkpoint: { ...f.checkpoint, consumedReviewDecisionFeedback: consumedFeedback } }
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 31, startedAt: new Date(f.checkpoint.runStartedAt), usage })
    const refs = Array.from({ length: 4 }, (_, index) => ({ source: 'continuity' as const, reportId: 'current-report', findingId: String(index) }))
    let state = { ...f.state(['continuity', 'quality']), decisionPending: true, requiredDecisions: refs }
    mocks.reviewReadiness.mockImplementation(async () => state)
    mocks.reviewProbe.mockResolvedValue({ open: false, code: 'REVIEW_AUTOMATION_STOPPED', message: 'Original paid revision already consumed.' })
    const edit = tool('chapter_edit_range', async () => {
      state = { ...state, continuityErrorCount: 0, decisionPending: false }
      return { output: '已按当前正文处理意见。' }
    }, false)
    const commit = tool('chapter_bridge_commit', async () => {
      expect(state.continuityErrorCount).toBe(4)
      state = { ...state, decisionPending: false }
      mocks.committedChapter.mockResolvedValue(true)
      return { output: '本章已提交。' }
    }, false)
    const critic = tool('continuity_validate', async () => { throw Error('The complete current report must be reused') })
    mocks.tools = [edit, commit, critic]
    queue(response('', [call('ordinary-commit', commit.name, JSON.stringify({ compilationId: 'comp', retainedFindings: refs.map(ref => ({ ...ref, reason: '原文保留作者原定事实与当前表达，实际报告意见明确留给作者复核，未冒称修复。' })) }))]), response('已明确保留四条报告意见并提交当前正文。'))
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
      expect(edit.execute).not.toHaveBeenCalled()
      expect(state.continuityErrorCount).toBe(4)
      expect(mocks.chapters[0].revision).toBe(4)
      expect(commitEffect(commit)).toHaveBeenCalledOnce()
      expect(critic.execute).not.toHaveBeenCalled()
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
      expect(mocks.runs.get('run')?.usage.checkpoint).toMatchObject({
        reviewAttempts: f.checkpoint.reviewAttempts, consumedReviewDecisionFeedback: consumedFeedback,
      })
  })
  it.each(['unspent', 'alias-consumed'] as const)('%s retains old claim audits while an ordinary current call gets its own real unknown outcome', async scenario => {
    const local = { compilationId: 'comp', chapterId: 'c', revision: 4, toolName: 'continuity_validate' as const, callId: 'initial-zero-call' }
    const f = saved(0, [local])
    f.taskSpec.scope.continuityReportProtocol = 5
    const originalKey = 'comp:c:4:continuity_validate:protocol8'
    const alias = 'review-recovery:author-continue:initial:initial-zero-call'
    f.checkpoint.reviewAttempts.push(originalKey, ...(scenario === 'alias-consumed' ? [alias] : []))
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 11, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    mocks.requestRecovery.mockResolvedValue([{ ...local, notDispatched: true, initialAssessmentUnspent: true, reconciliation: {
      status: 'terminal_failed_billing_known', sourceRunId: 'run', sourceResultId: 'initial-zero-result', sourceReportId: null,
      usageIds: [], admissionId: 'author-continue:initial', currentRevision: 4, currentContentHash: f.contentHash,
    } }])
    mocks.reviewReadiness.mockResolvedValue(readiness('missing', 'complete', 4))
    const critic = tool('continuity_validate', async () => {
      Object.assign(beginTextRequest('one-original-phase-request').record, { status: 'unknown', billingKnown: false })
      return { output: 'The original request is now unknown; do not send again.', outcome: 'failed', failureCode: 'AI_PROVIDER_TRANSPORT' }
    })
    mocks.tools = [critic]
    queue(response('', [call('current-continuity', critic.name, '{"compilationId":"comp"}')]))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledOnce()
    const checkpoint = mocks.runs.get('run')?.usage?.checkpoint
    expect(checkpoint.reviewAttempts).toEqual(expect.arrayContaining(f.checkpoint.reviewAttempts))
    expect(checkpoint.reviewAttempts.filter((key: string) => key === originalKey)).toHaveLength(1)
    expect(checkpoint.reviewAttempts.filter((key: string) => key === alias)).toHaveLength(scenario === 'alias-consumed' ? 1 : 0)
    expect(checkpoint.pendingReviews).toEqual([{ compilationId: 'comp', chapterId: 'c', revision: 4, toolName: 'continuity_validate', callId: 'current-continuity' }])
    expect(events().filter(event => event.type === 'review.reconciled')).toHaveLength(1)
    expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
    if (scenario === 'unspent') {
      const notice = String(mocks.runs.get('run')?.errorMessage ?? mocks.runs.get('run')?.outputSummary)
      expect(notice).toBe('连续性检查未完成。正文已保留。')
      expect(notice.length).toBeLessThan(40)
    }
    const stopped = structuredClone(mocks.runs.get('run')!)
    mocks.update.mockResolvedValueOnce(stopped as never)
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(critic.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledOnce()
  })
  it('closes only the proven local refusal without creating a paid recovery key or clearing another unknown request', async () => {
    const local = { compilationId: 'comp', chapterId: 'c', revision: 4, toolName: 'continuity_validate' as const, callId: 'local-refusal' }
    const unknown = { ...local, toolName: 'quality_analyze' as const, callId: 'unresolved-quality' }
    const f = saved(9, [local, unknown])
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 34, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    mocks.requestRecovery.mockResolvedValue([{ ...local, notDispatched: true, reconciliation: {
      status: 'terminal_failed_billing_known', sourceRunId: 'run', sourceResultId: 'local-result', sourceReportId: null,
      usageIds: [], admissionId: 'author-continue:local', currentRevision: 4, currentContentHash: f.contentHash,
    } }])
    mocks.reviewReadiness.mockResolvedValue(readiness('incomplete', 'missing', 4))
    const critic = tool('continuity_validate', async () => { throw Error('No provider retry is authorized') })
    mocks.tools = [critic]
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(critic.execute).not.toHaveBeenCalled()
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(events().filter(event => event.type === 'review.reconciled')).toEqual([
      expect.objectContaining({ callId: local.callId, receipt: expect.objectContaining({ usageIds: [] }) }),
    ])
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: {
      pendingReviews: [unknown], reviewAttempts: f.checkpoint.reviewAttempts, stagnantBatches: 9,
      writeProgress: 3, readProgress: 3, tokenBudget: 500, maxTurns: 1,
    } })
    expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
  })
  it.each(['bootstrap', 'saved'] as const)('keeps complete unknown terminal opinions intact through repeated observations until the actual budget ends: %s', async scenario => {
    const f = saved(7)
    f.checkpoint.progressSignatures = [f.signature('continuity'), f.signature('quality')]
    f.checkpoint.reviewAttempts.push('settled-continuity:comp:c:4:continuity_validate:protocol8')
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 18, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    const complete = (): ChapterReviewReadiness => ({ ...f.state(['continuity', 'quality', 'terminal']), continuityErrorCount: 0,
      decisionPending: false, qualityCandidateCount: 0, terminalReview: { state: 'unverified', unresolved: [{ path: 'exitState.openLoops.0', verdict: 'unknown' }] } })
    let state = scenario === 'bootstrap' ? readiness('incomplete', 'complete', 4) : complete()
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => { state = complete(); return { output: '完整终态报告已保存，unknown仍未获支持，未提交。', reviewCompleted: true } })
    const read = tool('chapter_bridge_get', async () => ({ output: '完整报告和候选原样保留；unknown需要按真实证据处理。' }), true)
    mocks.tools = [check, read]
    if (scenario === 'bootstrap') queue(response('', [call('current-continuity', check.name, '{"compilationId":"comp"}')]))
    queue(...Array.from({ length: 7 }, (_, index) => response('', [call(`handle-terminal-${index}`, read.name, '{"compilationId":"comp"}')])) )
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(check.execute).toHaveBeenCalledTimes(scenario === 'bootstrap' ? 1 : 0)
    expect(mocks.continuedContinuity).not.toHaveBeenCalled()
    expect(mocks.offlineContinuity).not.toHaveBeenCalled()
    expect(read.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(scenario === 'bootstrap' ? 9 : 8)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(mocks.runs.get('run')?.usage.totalTokens).toBe(f.usage.totalTokens + (scenario === 'bootstrap' ? 80 : 70))
    const checkpoint = mocks.runs.get('run')?.usage?.checkpoint
    expect(checkpoint.progressSignatures).toEqual(expect.arrayContaining(f.checkpoint.progressSignatures))
    expect(checkpoint.pendingReviews ?? []).toEqual([])
    expect(await mocks.committedChapter()).toBe(false)
    expect(checkpoint.stagnantBatches).toBeGreaterThanOrEqual(4)
    expect(checkpoint).toMatchObject({ tokenBudget: 500, maxTurns: 1, writeProgress: 3, readProgress: 3, reviewAttempts: expect.arrayContaining(['old-unconfirmed-attempt']) })
    expect(state.terminalReview).toMatchObject({ state: 'unverified', unresolved: [{ verdict: 'unknown' }] })
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })
  it('reads a persisted current continuity report after unknown quality without requesting another reviewer or paid wrap-up', async () => {
    const f = saved(9)
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 24, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    let state = readiness('incomplete', 'missing', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    mocks.offlineContinuity.mockResolvedValue({ chapter: { id: 'c', revision: 4, content: '原文' }, coverage: { contentHash: f.contentHash },
      validationHash: 'd'.repeat(64), audit: { admissionKey: 'continuity-author-recovery:' + 'e'.repeat(64) } } as never)
    let unknown: ReturnType<typeof beginTextRequest>['record'] | undefined
    const quality = tool('quality_analyze', async () => {
      unknown = beginTextRequest('unknown-quality-usage').record
      unknown.status = 'unknown'; unknown.billingKnown = false
      throw new DataAccessError(502, 'AI_PROVIDER_ERROR', 'synthetic provider failure')
    })
    const continuity = tool('chapter_bridge_get', async () => { state = { ...f.state(['continuity']), quality: 'missing', ready: false }; return { output: '完整原连续性报告离线恢复，4条错误保留；没有模型请求' } })
    mocks.tools = [quality, continuity]
    queue(response('', [call('unknown-quality', quality.name, '{"compilationId":"comp"}'), call('offline-continuity', continuity.name, '{"compilationId":"comp"}')]), response('不得派发的额外付费收尾'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(quality.execute).toHaveBeenCalledOnce(); expect(continuity.execute).toHaveBeenCalledOnce()
    expect(continuity.execute).toHaveBeenCalledWith(expect.anything(), { compilationId: 'comp' })
    expect(mocks.offlineContinuity).not.toHaveBeenCalled()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', toolName: 'chapter_bridge_get', ok: true }))
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(unknown).toMatchObject({ usageId: 'unknown-quality-usage', status: 'unknown', billingKnown: false })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1060, checkpoint: { stagnantBatches: 0, readProgress: 3, writeProgress: 3,
      tokenBudget: 500, maxTurns: 1, inputProtocolRecovery: f.checkpoint.inputProtocolRecovery, progressSignatures: expect.arrayContaining([f.signature('continuity')]),
      pendingReviews: [{ callId: 'unknown-quality', toolName: 'quality_analyze', revision: 4, chapterId: 'c', compilationId: 'comp' }],
      reviewAttempts: expect.arrayContaining(['old-unconfirmed-attempt', 'comp:c:4:quality_analyze']) } })
    const notices = events().filter(event => event.type === 'error').map(event => event.message).join('\n')
    expect(notices).toBe('')
    expect(mocks.runs.get('run')?.errorMessage).toBeNull()
    expect(mocks.runs.get('run')?.outputSummary).toBe('质量检查未完成。正文已保留。')
    expect(events()).toContainEqual(expect.objectContaining({ type: 'run.paused', reason: 'review_receipt_pending' }))
    expect(state.continuity).toBe('complete')
    expect(notices).not.toContain('连续多轮没有推进')
    expect(events()).not.toContainEqual(expect.objectContaining({ type: 'text.final', text: expect.stringContaining('质量检查未完成') }))
    expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
    expect(events().find(event => event.type === 'tool.result' && event.callId === 'unknown-quality')).not.toHaveProperty('reviewRequestFinished')
  })
  it.each(['ordinary-read', 'web-search', 'web-read', 'ask-user', 'no-proof', 'valid-proof', 'proof-lost', 'quality', 'write', 'creative', 'foreign-chapter'] as const)('unknown request permits only safe independent work in its batch: %s', async scenario => {
    const f = saved(9)
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 24, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    let state = readiness('incomplete', 'missing', 4)
    mocks.reviewReadiness.mockImplementation(async () => state)
    const quality = tool('quality_analyze', async () => {
      const record = beginTextRequest('held-unknown-quality').record
      record.status = 'unknown'; record.billingKnown = false
      throw new DataAccessError(502, 'AI_PROVIDER_ERROR', 'synthetic unknown')
    })
    const continuity = tool('continuity_validate', async () => {
      if (scenario === 'proof-lost') return { outcome: 'failed', failureCode: 'CONTINUITY_INPUT_STALE', output: '离线凭据改变；没有模型请求',
        reviewRequestFinished: { version: 1, chapterId: 'c', revision: 4, contentHash: f.contentHash } }
      state = { ...f.state(['continuity']), quality: 'missing', ready: false }
      return { output: '原报告离线恢复，正文与费用未变' }
    })
    const name = scenario === 'ordinary-read' ? 'chapter_read' : scenario === 'quality' ? 'quality_analyze'
      : ['valid-proof', 'proof-lost'].includes(scenario) ? 'chapter_bridge_get'
      : scenario === 'web-search' ? 'web_search' : scenario === 'web-read' ? 'web_read' : scenario === 'ask-user' ? 'ask_user'
        : scenario === 'write' ? 'chapter_write' : scenario === 'creative' ? 'creative_critique' : 'continuity_validate'
    const externalRequest = vi.fn(), charge = vi.fn()
    const independent = name === 'continuity_validate' ? continuity : name === 'quality_analyze' ? quality : tool(name, async () => {
      if (name === 'web_search' || name === 'web_read') { charge(); externalRequest() }
      // Reading an already persisted report is ordinary local observation;
      // the removed offline-review capability is not a current dispatch path.
      if (name === 'chapter_bridge_get') {
        if (scenario === 'proof-lost') return { outcome: 'failed', failureCode: 'CONTINUITY_INPUT_STALE', output: '当前报告绑定已变化，未判通过，也未请求模型。' }
        state = { ...f.state(['continuity']), quality: 'missing', ready: false }
        return { output: '本章r4完整连续性报告已读取，4条真实错误仍保留。' }
      }
      return { output: '普通读取内容' }
    }, name !== 'chapter_write')
    if (['valid-proof', 'proof-lost', 'foreign-chapter'].includes(scenario)) mocks.offlineContinuity.mockResolvedValue({ chapter: { id: 'c', revision: 4, content: '原文' }, coverage: { contentHash: f.contentHash },
      validationHash: 'd'.repeat(64), audit: { admissionKey: 'continuity-author-recovery:' + 'e'.repeat(64) } } as never)
    mocks.tools = [quality, ...(independent === quality ? [] : [independent])]
    queue(response('', [call('unknown', quality.name, '{"compilationId":"comp"}'), call('independent', name,
      scenario === 'foreign-chapter' ? '{"compilationId":"comp","chapterId":"other"}' : '{"compilationId":"comp"}')]), response('不得付费派发的收尾'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(quality.execute).toHaveBeenCalledOnce()
    if (independent !== quality) expect(independent.execute).toHaveBeenCalledTimes(['ordinary-read', 'valid-proof', 'proof-lost'].includes(scenario) ? 1 : 0)
    if (scenario === 'valid-proof' || scenario === 'proof-lost') {
      expect(independent.execute).toHaveBeenCalledWith(expect.anything(), { compilationId: 'comp' })
      expect(continuity.execute).not.toHaveBeenCalled()
      expect(mocks.offlineContinuity).not.toHaveBeenCalled()
      expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'independent', toolName: 'chapter_bridge_get', ok: scenario === 'valid-proof' }))
      expect(state.continuity).toBe(scenario === 'valid-proof' ? 'complete' : 'incomplete')
    }
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(charge).not.toHaveBeenCalled(); expect(externalRequest).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1060, checkpoint: { writeProgress: 3, tokenBudget: 500, maxTurns: 1,
      inputProtocolRecovery: f.checkpoint.inputProtocolRecovery, pendingReviews: [{ callId: 'unknown', toolName: 'quality_analyze', chapterId: 'c', revision: 4, compilationId: 'comp' }] } })
    if (!['ordinary-read', 'valid-proof', 'proof-lost'].includes(scenario)) {
      const rejected = events().filter(event => event.type === 'tool.deferred' && event.callId === 'independent')
      expect(rejected).toEqual([expect.objectContaining({ type: 'tool.deferred', callId: 'independent', toolName: name, execution: 'not_dispatched',
        reason: '独立检查仍有未确认的请求；本次只允许普通读取，未派发新检查模型、未执行写入。' })])
      expect(events().filter(event => (event.type === 'tool.call' || event.type === 'tool.result') && event.callId === 'independent')).toEqual([])
      expect(rejected[0]).not.toHaveProperty('reviewRequestFinished')
    }
    const signatures = (mocks.runs.get('run')?.usage as { checkpoint: { progressSignatures: string[] } }).checkpoint.progressSignatures
    expect(signatures.includes(f.signature('continuity'))).toBe(scenario === 'valid-proof')
    expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
  })
  it.each(['other-phase', 'same-phase', 'other-chapter', 'other-version', 'duplicate'] as const)('resume cp10 %s observes independent truth without dispatch, counter reset or unknown retirement', async scenario => {
    const pending = { compilationId: 'comp', chapterId: scenario === 'other-chapter' ? 'other' : 'c', revision: scenario === 'other-version' ? 3 : 4,
      toolName: 'quality_analyze' as const, callId: 'old-unknown-quality' }
    const f = saved(10, [pending])
    const phases: Array<'continuity' | 'quality' | 'decision'> = scenario === 'other-phase' || scenario === 'duplicate' ? ['continuity'] : ['quality', 'decision']
    if (scenario === 'duplicate') f.checkpoint.progressSignatures.push(f.signature('continuity'))
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 25, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    mocks.reviewReadiness.mockResolvedValue(f.state(phases))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(mocks.chat).not.toHaveBeenCalled()
    const expected = scenario === 'other-phase' ? [f.signature('continuity')] : scenario === 'other-chapter' ? [f.signature('quality'), f.signature('decision')]
      : scenario === 'other-version' ? [f.signature('quality')] : []
    const checkpoint = (mocks.runs.get('run')?.usage as { checkpoint: typeof f.checkpoint }).checkpoint
    expect(checkpoint.progressSignatures).toEqual([...f.checkpoint.progressSignatures, ...expected])
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1050, checkpoint: { stagnantBatches: 10, readProgress: 3, writeProgress: 3,
      tokenBudget: 500, maxTurns: 1, inputProtocolRecovery: f.checkpoint.inputProtocolRecovery, pendingReviews: [pending], reviewAttempts: f.checkpoint.reviewAttempts } })
    expect(mocks.runs.get('run')?.errorMessage).toBeNull()
    expect(mocks.runs.get('run')?.outputSummary).toContain('章节检查未完成。正文已保留。')
    expect(events().at(-1)).toMatchObject({ type: 'run.paused', reason: 'review_receipt_pending' })
    expect(events().some(event => event.type === 'text.final')).toBe(false)
  })
  it('cannot early-deliver a concurrently complete manuscript while a quality request is unknown', async () => {
    const f = saved(9)
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 24, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    mocks.reviewReadiness.mockResolvedValue(readiness('complete', 'missing', 4))
    let unknown = false
    const offeredDelivery = { text: '另一个目标或并发写入已经完成' }
    const deliveryRead = vi.spyOn(await import('../../api/lib/agent/writing-scope.js'), 'readCompletedWritingDelivery')
      .mockImplementation(async () => unknown ? offeredDelivery as never : null)
    try {
    const quality = tool('quality_analyze', async () => {
      const record = beginTextRequest('concurrent-complete-unknown').record
      record.status = 'unknown'; record.billingKnown = false; unknown = true
      throw new DataAccessError(502, 'AI_PROVIDER_ERROR', 'synthetic unknown')
    })
    const reader = tool('chapter_read', async () => ({ output: '安全本地读取已完成，未知质量调用保留' }))
    mocks.tools = [quality, reader]
    queue(response('', [call('held-quality', quality.name, '{"compilationId":"comp"}'), call('safe-read-after-complete', reader.name, '{"chapterId":"c"}')]), response('不得生成的完成收尾'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(reader.execute).toHaveBeenCalledOnce(); expect(mocks.chat).toHaveBeenCalledOnce()
    expect(deliveryRead.mock.results.every(result => result.type === 'return')).toBe(true)
    expect(await Promise.all(deliveryRead.mock.results.map(result => result.value))).not.toContain(offeredDelivery)
    expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
    expect(events().some(event => event.type === 'run.finished' && event.status === 'succeeded')).toBe(false)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { pendingReviews: [{ callId: 'held-quality', revision: 4,
      chapterId: 'c', compilationId: 'comp', toolName: 'quality_analyze' }], writeProgress: 3, tokenBudget: 500, inputProtocolRecovery: f.checkpoint.inputProtocolRecovery } })
    } finally { deliveryRead.mockRestore() }
  })
  it('keeps ordinary no-pending current phases counted once with the existing semantics', async () => {
    const f = saved(9)
    mocks.update.mockResolvedValueOnce({ taskSpec: f.taskSpec, currentTurn: 25, startedAt: new Date(f.checkpoint.runStartedAt), usage: f.usage })
    mocks.reviewReadiness.mockResolvedValue(f.state(['continuity', 'quality']))
    queue(response('当前检查报告保留。'))
    await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt, resume: true })
    expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { readProgress: 3, writeProgress: 3, tokenBudget: 500, maxTurns: 1,
      progressSignatures: [f.checkpoint.progressSignatures[0], f.signature('continuity'), f.signature('quality')] } })
    expect(mocks.chat).toHaveBeenCalledOnce()
  })
})


describe('failed tool observations retain known partial results', () => {
  it.each([
    { name: 'task_spawn', failureCode: 'TASK_SPAWN_PARTIAL_FAILURE', output: '已启动窗口 started-child；另一窗口启动结果未确认。',
      display: { kind: 'taskOrchestration', mode: 'spawn', detail: '一份分工已启动，另一份未确认', windows: [
        { sessionId: 'started-child', title: '已启动分工', status: 'running', summary: '原窗口已保存的交付仍可核对' },
      ] } },
    { name: 'chapter_write', failureCode: 'QUALITY_REPORT_INCOMPLETE', output: '正文已保存到 r2；质量报告未完成，不能冒充整项完成。',
      display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '第一章', before: '当前章节正文', after: '已保存的新正文',
        appliedDirectly: true, revision: 2 } },
  ] satisfies Array<{ name: string; failureCode: string; output: string; display: NonNullable<ToolResult['display']> }>) (
    '$name emits and returns its known display while preserving binary failure without another dispatch', async ({ name, failureCode, output, display }) => {
      const usageBefore = structuredClone(mocks.runs.get('run')?.usage)
      const ctx = context(), childStarted = vi.fn()
      const admitted = tool(name, async () => {
        if (name === 'task_spawn') {
          childStarted('started-child', 'started-run')
          ctx.emit({ type: 'task.spawned', messageId: 'message', callId: 'partial', sessions: [
            { sessionId: 'started-child', runId: 'started-run', novelId: 'novel', title: '已启动分工' },
          ] })
        } else {
          mocks.chapters[0].content = '已保存的新正文'
          mocks.chapters[0].revision = 2
        }
        return { outcome: 'failed', failureCode, output, summary: '保留已知成果，整项尚未完成', display }
      }, false)
      const outcome = await handleToolCall(call('partial', name), [admitted], ctx, { emit: mocks.emit }, 'message', 'run')
      expect(outcome).toMatchObject({ failureCode, unresolvedTextRequest: false,
        part: { type: 'tool-call', callId: 'partial', toolName: name, status: 'failed', display } })
      expect(outcome.observation).toContain(output)
      expect(events().filter(event => event.type === 'tool.result')).toEqual([
        expect.objectContaining({ callId: 'partial', toolName: name, ok: false, failureCode, display }),
      ])
      expect(events().filter(event => event.type === 'tool.call')).toHaveLength(1)
      expect(events().some(event => event.type === 'tool.result' && event.ok)).toBe(false)
      expect(admitted.execute).toHaveBeenCalledOnce()
      expect(mocks.chat).not.toHaveBeenCalled()
      expect(mocks.modelRuntime).not.toHaveBeenCalled()
      expect(mocks.runs.get('run')?.usage).toEqual(usageBefore)
      if (name === 'task_spawn') {
        expect(childStarted).toHaveBeenCalledExactlyOnceWith('started-child', 'started-run')
        expect(events().filter(event => event.type === 'task.spawned')).toHaveLength(1)
        expect(outcome.observation).toContain('另一窗口启动结果未确认')
      } else {
        expect(mocks.chapters[0]).toMatchObject({ content: '已保存的新正文', revision: 2 })
        expect(childStarted).not.toHaveBeenCalled()
      }
    })
  it('does not fabricate a display or another attempt for an ordinary failure without artifacts', async () => {
    const admitted = tool('task_spawn', async () => ({ outcome: 'failed', failureCode: 'TASK_SPAWN_FAILED', output: '没有取得成功启动回执。' }), false)
    const outcome = await handleToolCall(call('no-artifact', admitted.name), [admitted], context(), { emit: mocks.emit }, 'message', 'run')
    expect(outcome).toMatchObject({ failureCode: 'TASK_SPAWN_FAILED', part: { status: 'failed' } })
    expect(outcome.part).not.toHaveProperty('display')
    const results = events().filter(event => event.type === 'tool.result')
    expect(results).toEqual([expect.objectContaining({ callId: 'no-artifact', ok: false, failureCode: 'TASK_SPAWN_FAILED' })])
    expect(results[0]).not.toHaveProperty('display')
    expect(events().filter(event => event.type === 'task.spawned')).toHaveLength(0)
    expect(admitted.execute).toHaveBeenCalledOnce()
    expect(mocks.chat).not.toHaveBeenCalled(); expect(mocks.modelRuntime).not.toHaveBeenCalled()
  })
})


describe('authenticated human Continue has an ordinary local convergence window', () => {
  function failed20(priorBatches = 0) {
    const prompt = '修改第一章', taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 1, chapterId: 'c' }], titleAndBodyOnly: false, repairAuthorized: true }
    mocks.currentOriginal = { prompt, taskSpec }; mocks.chapters[0].revision = 3
    const feedback = { key: 'b'.repeat(64), taskId: taskSpec.id, userId: 'user', novelId: 'novel', chapterId: 'c',
      orderIndex: 1, compilationId: 'comp', revision: 3, contentHash: persistedContentHash(mocks.chapters[0].content) }
    const observedChapterRange = { targetId: 'c', contentHash: feedback.contentHash, start: 0, end: mocks.chapters[0].content.length }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 2000,
      activeExecutionMs: 100, stagnantBatches: 4 + priorBatches, resumeCount: 0, compactionCount: 0, maxTurns: 1, tokenBudget: 500,
      writeProgress: 3, writeBaseline: 0, readProgress: 7, readBaseline: 0, progressSignatures: ['read-range:' + JSON.stringify(['c', feedback.contentHash]) + ':0-' + observedChapterRange.end], consumedReviewDecisionFeedback: [feedback.key],
      reviewAttempts: ['original-paid-first', 'original-paid-second'], pendingReviews: [], toolRestrictions: [] }
    const usage = { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, checkpoint }
    const at = (seq: number) => new Date(checkpoint.runStartedAt + seq * 10)
    const add = (id: string, seq: number, body: AgentStreamEventBody) => mocks.runEvents.push({ id, runId: 'run', seq,
      type: body.type, payload: { ...body, runId: 'run', seq, ts: at(seq).toISOString() }, createdAt: at(seq) })
    add('failed20', 1, { type: 'run.finished', status: 'failed', usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050 }, artifacts: [], outputSummary: '' })
    if (priorBatches) {
      add('first-author-start', 2, { type: 'run.started', agent: { type: 'test', title: 'Test', model: 'speed' }, mode: 'build', title: 'Continue',
        authorContinue: { eventId: 'failed20', afterSeq: 1 } })
      for (let index = 0; index < priorBatches; index++) add('finished-batch-' + index, index + 3, { type: 'step.finish', turn: 21 + index,
        usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10 } })
    }
    const state = { ...readiness('complete', 'complete', 3), continuityErrorCount: 1, decisionPending: true, decisionFeedback: feedback }
    mocks.reviewReadiness.mockResolvedValue(state)
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 20 + priorBatches, startedAt: new Date(checkpoint.runStartedAt), usage })
    const params = (author = true) => ({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build' as const,
      prompt: '继续', resume: true, ...(author ? { authorContinue: { eventId: 'failed20', afterSeq: Math.max(...mocks.runEvents.map(event => event.seq)) } } : {}) })
    const protectedEvidence = () => expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: {
      consumedReviewDecisionFeedback: [feedback.key], reviewAttempts: checkpoint.reviewAttempts, tokenBudget: 500, maxTurns: 1 } })
    return { checkpoint, feedback, state, usage, params, add, observedChapterRange, protectedEvidence }
  }

  it.each(['chapter_edit_range', 'chapter_write'] as const)('allows read then %s CAS at old stagnant four without consuming feedback or paying for another check', async action => {
    const f = failed20(), before = mocks.chapters[0].content, after = 'Actual revised synthetic body.'
    const cas = vi.fn(async () => {
      expect(mocks.chapters[0]).toMatchObject({ revision: 3, content: before })
      Object.assign(mocks.chapters[0], { revision: 4, content: after })
    })
    const read = tool('chapter_read', async () => { f.protectedEvidence(); return { output: before, reviewDecisionFeedback: f.feedback, observedChapterRange: f.observedChapterRange } })
    const write = tool(action, async () => {
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { stagnantBatches: 5, writeProgress: 3 } })
      await cas()
      return { output: 'Body saved at r4; no new assessment or commit claimed.', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: 'Synthetic',
        before, after, revision: 4, appliedDirectly: true } }
    }, false)
    const critic = tool('continuity_validate', async () => { throw Error('Original paid claims must not dispatch again') })
    const commit = tool('chapter_bridge_commit', async () => { throw Error('No terminal commit has been requested') }, false)
    mocks.tools = [read, write, critic, commit]
    queue(response('', [call('current-read', read.name, '{"chapterId":"c"}')]), response('', [call('ordinary-patch', action,
      action === 'chapter_edit_range' ? JSON.stringify({ chapterId: 'c', oldText: before, newText: after }) : JSON.stringify({ chapterId: 'c', content: after }))]))
    mocks.chat.mockImplementationOnce(async () => {
      expect(cas).toHaveBeenCalledOnce()
      expect(mocks.runs.get('run')?.usage).toMatchObject({ checkpoint: { stagnantBatches: 0, writeProgress: 4 } })
      throw new DOMException('Synthetic user stop after the confirmed effect', 'AbortError')
    })
    await executeAgentRun(f.params())
    expect(read.execute).toHaveBeenCalledOnce(); expect(write.execute).toHaveBeenCalledOnce(); expect(cas).toHaveBeenCalledOnce()
    expect(critic.execute).not.toHaveBeenCalled(); expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(mocks.chapters[0]).toMatchObject({ content: after, revision: 4 })
    f.protectedEvidence()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1070, checkpoint: { stagnantBatches: 0, writeProgress: 4 } })
    expect(events().at(-1), JSON.stringify({ modelCalls: mocks.chat.mock.calls.length, notices: events().filter(event => event.type === 'error') })).toMatchObject({ type: 'run.paused' })
  })

  it.each([0, 1, 3])('records all authorized reads after %s prior batches and ends only at the actual fixture budget', async prior => {
    const f = failed20(prior), observedStarts: number[] = []
    const read = tool('chapter_read', async (_ctx, args) => {
      observedStarts.push((args as { start: number }).start)
      return { output: 'Same known body; unresolved findings remain unresolved.', reviewDecisionFeedback: f.feedback, observedChapterRange: f.observedChapterRange }
    })
    const critic = tool('continuity_validate', async () => { throw Error('No new paid check') })
    const commit = tool('chapter_bridge_commit', async () => { throw Error('No report decision or commit effect') }, false)
    mocks.tools = [read, critic, commit]
    queue(...Array.from({ length: 5 }, (_, index) => response('', [call('read-' + index, read.name, JSON.stringify({ chapterId: 'c', start: index }))])))
    await executeAgentRun(f.params())
    expect(observedStarts).toEqual([0, 1, 2, 3, 4])
    expect(mocks.chat).toHaveBeenCalledTimes(6); expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(read.execute).toHaveBeenCalledTimes(5)
    expect(critic.execute).not.toHaveBeenCalled(); expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1100, checkpoint: { stagnantBatches: 9 + prior, writeProgress: 3, readProgress: 7 } })
    f.protectedEvidence()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
    if (prior === 0) {
      const stopped = structuredClone(mocks.runs.get('run')!)
      mocks.chat.mockReset().mockImplementation(async () => fixtureBudgetExhausted())
      mocks.update.mockResolvedValueOnce(stopped as never)
      await executeAgentRun(f.params())
      expect(mocks.chat).toHaveBeenCalledOnce()
      expect(observedStarts).toEqual([0, 1, 2, 3, 4])
      expect(read.execute).toHaveBeenCalledTimes(5)
      expect(mocks.fixtureBudgetExhaustions).toBe(2)
      f.protectedEvidence()
      expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1100, checkpoint: { stagnantBatches: 9, writeProgress: 3, readProgress: 7 } })
      expect(critic.execute).not.toHaveBeenCalled(); expect(commitEffect(commit)).not.toHaveBeenCalled()
    }
  })

  it.each([0, 1])('replays the actual persisted crash boundary and records all later reads without a historical %s stop window', async historical => {
    const f = failed20()
    f.checkpoint.stagnantBatches = historical
    const observedCalls: string[] = []
    const read = tool('chapter_read', async ctx => { observedCalls.push(ctx!.callId); return { output: 'Same known body; no new progress.', reviewDecisionFeedback: f.feedback, observedChapterRange: f.observedChapterRange } })
    const critic = tool('continuity_validate', async () => { throw Error('No new paid check') })
    mocks.tools = [read, critic]
    let saved: typeof mocks.runs extends Map<string, infer Row> ? Row | undefined : never
    mocks.emit.mockImplementation(body => {
      if (body.type === 'step.finish' && !saved) saved = structuredClone(mocks.runs.get('run')!)
    })
    queue(response('', [call('before-crash-read', read.name, '{"chapterId":"c","start":0}')]))
    mocks.chat.mockImplementationOnce(async () => { throw new DOMException('Synthetic crash after first persisted finish', 'AbortError') })
    await executeAgentRun(f.params())
    expect(saved?.usage).toMatchObject({ checkpoint: { stagnantBatches: historical + 1, writeProgress: 3,
      consumedReviewDecisionFeedback: [f.feedback.key], reviewAttempts: f.checkpoint.reviewAttempts } })
    const finished = mocks.runEvents.find(event => event.type === 'step.finish')!
    expect(finished).toBeDefined()
    // Reconstruct the exact post-finish crash boundary, excluding the later synthetic stop.
    mocks.runEvents.splice(0, mocks.runEvents.length, ...mocks.runEvents.filter(event => event.seq <= finished.seq))
    mocks.chat.mockReset(); mocks.update.mockResolvedValueOnce(saved as never)
    queue(...Array.from({ length: 4 }, (_, index) => response('', [call('after-crash-read-' + index, read.name,
      JSON.stringify({ chapterId: 'c', start: index + 1 }))])))
    await executeAgentRun(f.params())
    expect(observedCalls).toEqual(['before-crash-read', 'after-crash-read-0', 'after-crash-read-1', 'after-crash-read-2', 'after-crash-read-3'])
    expect(mocks.chat).toHaveBeenCalledTimes(5)
    expect(read.execute).toHaveBeenCalledTimes(5)
    expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(critic.execute).not.toHaveBeenCalled()
    f.protectedEvidence()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1100, checkpoint: { stagnantBatches: historical + 5, writeProgress: 3, readProgress: 7 } })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })

  it.each(['automatic', 'wrong-event', 'wrong-sequence', 'newer-terminal'] as const)('%s metadata never authorizes an out-of-scope write or resets paid history', async scenario => {
    const f = failed20(), before = structuredClone(mocks.chapters)
    if (scenario === 'newer-terminal') f.add('newer-stop', 2, { type: 'run.paused', reason: 'user_stop' })
    const read = tool('chapter_read', async () => ({ output: 'Current read only', reviewDecisionFeedback: f.feedback, observedChapterRange: f.observedChapterRange }))
    const write = tool('chapter_write', async (_ctx, args) => {
      expect((args as { chapterId: string }).chapterId).toBe('outside-author-scope')
      throw new DataAccessError(403, 'AUTHOR_CHAPTER_SCOPE', '历史Continue标记不能授权范围外章节。')
    }, false)
    mocks.tools = [read, write]
    queue(response('', [call('one-read', read.name, '{"chapterId":"c"}')]), response('', [call('unadmitted-write', write.name, '{"chapterId":"outside-author-scope","content":"unadmitted"}')]))
    const params = f.params(scenario !== 'automatic')
    if (scenario === 'wrong-event') params.authorContinue!.eventId = 'missing-stop'
    if (scenario === 'wrong-sequence') params.authorContinue!.afterSeq = 0
    await executeAgentRun(params)
    expect(mocks.chat).toHaveBeenCalledTimes(3); expect(mocks.fixtureBudgetExhaustions).toBe(1)
    expect(read.execute).toHaveBeenCalledOnce(); expect(write.execute).toHaveBeenCalledOnce()
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'unadmitted-write', ok: false, failureCode: 'AUTHOR_CHAPTER_SCOPE' }))
    expect(mocks.chapters).toEqual(before)
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1070, checkpoint: { stagnantBatches: 6, writeProgress: 3, readProgress: 7 } })
    expect(events()).toContainEqual(expect.objectContaining({ type: 'error', code: 'credits_exhausted' }))
    f.protectedEvidence()
  })

  it('keeps unknown pending outcome ahead of the new human local window with zero model/tool dispatch', async () => {
    const f = failed20(), unknown = { compilationId: 'comp', chapterId: 'c', revision: 3, toolName: 'continuity_validate' as const, callId: 'old-unknown' }
    Object.assign(f.checkpoint, { pendingReviews: [unknown] })
    const read = tool('chapter_read', async () => { throw Error('Unknown outcome blocks ordinary execution') })
    mocks.tools = [read]
    await executeAgentRun(f.params())
    expect(mocks.chat).not.toHaveBeenCalled(); expect(read.execute).not.toHaveBeenCalled()
    expect(mocks.runs.get('run')?.usage).toMatchObject({ totalTokens: 1050, checkpoint: { stagnantBatches: 4, pendingReviews: [unknown] } })
    f.protectedEvidence()
    expect(events().at(-1)).toMatchObject({ type: 'run.paused' })
  })
})

async function lateCandidateCommitFixture() {
  const { continuityDecisionBinding } = await import('../../api/lib/agent/chapter-review-guard.js')
  const { chapterBridgeCommitTool } = await import('../../api/lib/agent/tools/story-compiler-tools.js')
  const candidate = terminalCandidateSchema.parse({ exitState: { location: 'The clerk is beside the sealed desk.' } })
  const chapter = { id: 'c', revision: 3, content: 'The clerk is beside the sealed desk.' }
  Object.assign(mocks.chapters[0], chapter)
  let validation: Record<string, unknown> = { independentCheck: 'complete', checkedRevision: 3 }
  let state = readiness('missing', 'complete')
  const update = (reviewed = false) => {
    if (reviewed) state = { ...state, continuity: 'complete', ready: state.quality === 'complete', requiredTools: state.requiredTools.filter(item => item.name !== 'continuity_validate') }
    state = { ...state, revision: chapter.revision, decisionBinding: { contentHash: runtimeJson({ content: chapter.content }).hash,
    continuityBinding: continuityDecisionBinding('comp', chapter.revision, validation), qualityReportId: 'report', qualityReportHash: null },
    ...(reviewed ? { terminalReview: { state: 'supported' as const, currentResultVerified: true, deliveryEligible: true, unresolved: [] } } : {}) } }
  update()
  mocks.reviewReadiness.mockImplementation(async () => state)
  const compilation = vi.mocked((mocks.db.storyCompilation as { findFirst: ReturnType<typeof vi.fn> }).findFirst)
  compilation.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    expect(where).toMatchObject({ id: 'comp', userId: 'user', novelId: 'novel' })
    if (where.chapterId !== undefined) expect(where).toMatchObject({ chapterId: 'c', runId: 'run' })
    return { id: 'comp', runId: 'run', chapterId: 'c', chapter, validation }
  })
  const checked = tool('continuity_validate', async () => {
    validation = { ...validation, terminalCandidate: candidate }; update(true)
    return { output: 'Same body and proposed candidate independently checked.', reviewCompleted: true }
  })
  const original = { compilationId: 'comp', chapterSummary: 'The clerk waits beside the sealed desk.',
    retainedFindings: [{ source: 'quality', reportId: 'report', findingId: 'advice', reason: 'The current phrasing is intentional.' }] }
  const savedCommit = vi.fn()
  const committed = tool('chapter_bridge_commit', async (ctx, args) => {
    expect(ctx).toMatchObject({ userId: 'user', novelId: 'novel' })
    expect(args).toMatchObject({ compilationId: 'comp', chapterSummary: original.chapterSummary })
    const current = mocks.chapters.find(item => item.id === chapter.id)
    if (!current || current.revision !== chapter.revision || current.content !== chapter.content)
      throw new DataAccessError(409, 'CONTINUITY_INPUT_STALE', '正文版本已变化，未提交旧版本。')
    const journal = mocks.runEvents.find(event => event.type === 'tool.call' && (event.payload as { callId?: string }).callId === ctx.callId)
    expect((journal?.payload as { args?: unknown })?.args).toEqual(args)
    savedCommit(args, { id: current.id, revision: current.revision })
    mocks.committedChapter.mockResolvedValue(true)
    return { output: 'The unchanged proposal has been committed.' }
  }, false)
  committed.parameters = chapterBridgeCommitTool.parameters
  mocks.tools = [checked, committed]
  return { candidate, original, checked, committed, savedCommit, chapter, state: () => state, reviewed: () => { validation = { ...validation, terminalCandidate: candidate }; update(true) },
    setState: (patch: Partial<ChapterReviewReadiness>) => { state = { ...state, ...patch }; update() },
    restore: () => compilation.mockReset().mockResolvedValue(null) }
}

describe('late COMMIT candidate uses the registered review executor before its original effect', () => {
  it('checks a body-only report candidate once and commits the exact original reasons in the same main batch', async () => {
    const f = await lateCandidateCommitFixture()
    try {
      queue(response('', withExplicitChecks(call('original-commit', 'chapter_bridge_commit', JSON.stringify(f.original)), 'continuity_validate')), response('The saved chapter is complete.'))
      await run('写下一章')
      expect(f.checked.execute, JSON.stringify(events().filter(event => ['tool.call', 'tool.result', 'tool.deferred', 'error'].includes(event.type)))).toHaveBeenCalledOnce(); expect(f.committed.execute).toHaveBeenCalledOnce()
      expect(f.checked.execute).toHaveBeenCalledWith(expect.objectContaining({ callId: expect.stringMatching(/^explicit_review_/u) }), { compilationId: 'comp' })
      expect(vi.mocked(f.checked.execute).mock.calls[0][0].transaction).toBeUndefined()
      expect(f.committed.execute).toHaveBeenCalledWith(expect.anything(), f.original)
      expect(events().filter(event => event.type === 'tool.call').map(event => event.toolName)).toEqual(['continuity_validate', 'chapter_bridge_commit'])
      expect(events().filter(event => event.type === 'tool.result').map(event => [event.toolName, event.ok])).toEqual([['continuity_validate', true], ['chapter_bridge_commit', true]])
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } finally { f.restore() }
  })
  it('keeps an independent explicitly requested allow-review available after a real commit refusal', async () => {
    let state = readiness('missing', 'complete')
    mocks.reviewReadiness.mockImplementation(async () => state)
    const check = tool('continuity_validate', async () => { state = readiness('complete', 'complete'); return { output: '当前报告已保存。', reviewCompleted: true } })
    const commit = tool('chapter_bridge_commit', async () => { throw Error('Denied commit effect must not run') }, false)
    commit.permission.build = 'deny'; mocks.tools = [check, commit]
    const before = structuredClone(mocks.chapters)
    queue(response('', [call('denied-commit', commit.name, '{"compilationId":"comp"}')]),
      response('', [call('explicit-independent-check', check.name, '{"compilationId":"comp"}')]), response('独立检查报告已保存，提交未获授权。'))
    await run('检查当前章节')
    expect(commitEffect(commit)).not.toHaveBeenCalled()
    expect(check.execute).toHaveBeenCalledOnce()
    expect(check.execute).toHaveBeenCalledWith(expect.objectContaining({ callId: 'explicit-independent-check' }), { compilationId: 'comp' })
    expect(mocks.chapters).toEqual(before)
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'denied-commit', ok: false }))
    expect(events()).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'explicit-independent-check', ok: true }))
    expect(mocks.runs.get('run')?.usage.checkpoint.toolRestrictions ?? []).toEqual([])
  })
  it.each(['chapter_read', 'unregistered'] as const)('does not convert %s after a commit refusal into implicit paid review authority', async name => {
    mocks.reviewReadiness.mockResolvedValue(readiness('missing', 'complete'))
    const check = tool('continuity_validate', async () => { throw Error('No implicit paid request after refusal') })
    const read = tool('chapter_read', async () => ({ output: '当前正文仍保存。' }))
    const commit = tool('chapter_bridge_commit', async () => { throw Error('Denied commit effect') }, false)
    commit.permission.build = 'deny'; mocks.tools = [check, read, commit]
    const before = structuredClone(mocks.chapters)
    queue(response('', [call('refused', commit.name, '{"compilationId":"comp"}')]),
      response('', [call('unrelated', name, '{"chapterId":"c"}')]), response('本次没有提交，正文保留。'))
    await run('写下一章')
    expect(commitEffect(commit)).not.toHaveBeenCalled(); expect(check.execute).not.toHaveBeenCalled()
    expect(read.execute).toHaveBeenCalledTimes(name === 'chapter_read' ? 1 : 0)
    expect(mocks.chapters).toEqual(before)
    expect(mocks.runs.get('run')?.usage.checkpoint.pendingReviews ?? []).toEqual([])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })
  it('reuses the authenticated same-candidate result without another registered check', async () => {
    const f = await lateCandidateCommitFixture(); f.reviewed()
    try {
      queue(response('', [call('original-commit', 'chapter_bridge_commit', JSON.stringify(f.original))]), response('Complete.'))
      await run('写下一章')
      expect(f.checked.execute).not.toHaveBeenCalled(); expect(f.committed.execute).toHaveBeenCalledOnce()
    } finally { f.restore() }
  })
  it.each(['denied-commit', 'approval-denied', 'denied-check', 'failed-check', 'body-changed', 'still-unverified'] as const)(
    'does not submit or repeat the check after %s', async scenario => {
      const f = await lateCandidateCommitFixture()
      if (scenario === 'denied-commit') f.committed.permission.build = 'deny'
      if (scenario === 'approval-denied') { f.committed.permission.build = 'ask'; f.committed.alwaysConfirm = true }
      if (scenario === 'denied-check') f.checked.permission.build = 'deny'
      if (scenario === 'failed-check') vi.mocked(f.checked.execute).mockImplementation(async () => { f.setState({ continuity: 'incomplete' }); return { outcome: 'failed', failureCode: 'CONTINUITY_REPORT_INCOMPLETE', output: 'Physical reply invalid; retained.' } })
      if (scenario === 'body-changed') vi.mocked(f.checked.execute).mockImplementation(async () => { mocks.chapters[0].revision++; mocks.chapters[0].content += ' External edit.'; return { outcome: 'failed', failureCode: 'CONTINUITY_INPUT_STALE', output: 'Body changed outside the review; original report was not applied.', reviewCompleted: false, reviewOutcome: 'stale' } })
      if (scenario === 'still-unverified') vi.mocked(f.checked.execute).mockImplementation(async () => { f.setState({ continuity: 'incomplete' }); return { output: 'Current report remains invalid.', reviewCompleted: false, reviewOutcome: 'evidence_repair_required' } })
      try {
        mocks.chat.mockImplementation(async () => response('Current chapter remains saved; no further action.'))
        const commit = call('original-commit', 'chapter_bridge_commit', JSON.stringify(f.original))
        queue(response('', ['denied-commit', 'approval-denied'].includes(scenario) ? [commit] : withExplicitChecks(commit, 'continuity_validate')), response('Stopped with the saved proposal.'))
        await run('写下一章')
        const saved = ['denied-check', 'failed-check', 'still-unverified'].includes(scenario)
        if (saved) expect(f.savedCommit).toHaveBeenCalledOnce()
        else expect(f.savedCommit).not.toHaveBeenCalled()
        expect(f.checked.execute).toHaveBeenCalledTimes(['denied-commit', 'approval-denied', 'denied-check'].includes(scenario) ? 0 : 1)
        const commitResult = events().find(event => event.type === 'tool.result' && event.toolName === 'chapter_bridge_commit')
        expect(commitResult).toMatchObject({ ok: saved })
        if (scenario === 'body-changed') {
          expect(commitResult).toMatchObject({ failureCode: 'CONTINUITY_INPUT_STALE' })
          expect(mocks.chapters[0].revision).toBe(4)
          expect(f.chapter.revision).toBe(3)
        }
        if (scenario === 'failed-check' || scenario === 'still-unverified') expect(f.state().continuity).toBe('incomplete')
      } finally { f.restore() }
    })
  it('returns newly reported prose opinions to the Writer and commits only after real current reasons are supplied', async () => {
    const f = await lateCandidateCommitFixture()
    const fresh = { source: 'continuity' as const, reportId: 'current-continuity', findingId: '0' }
    vi.mocked(f.checked.execute).mockImplementation(async () => { f.reviewed(); f.setState({ decisionPending: true, continuityErrorCount: 1, requiredDecisions: [fresh] });
      return { output: 'A current prose error remains for ordinary Writer handling.', reviewCompleted: true } })
    const resolved = { ...f.original, retainedFindings: [...f.original.retainedFindings, { ...fresh, reason: 'The original author scope retains this verified issue explicitly.' }] }
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      queue(response('', [call('explicit-review', 'continuity_validate', '{"compilationId":"comp"}')]),
        response('', [call('resolved-commit', 'chapter_bridge_commit', JSON.stringify(resolved))]), response('The saved chapter is complete.'))
      await run('写下一章', undefined, true)
      expect(logger.mock.calls.map(args => String(args.at(-1))), JSON.stringify(logger.mock.calls.map(args => String(args.at(-1))))).toEqual([])
      expect(f.checked.execute).toHaveBeenCalledOnce(); expect(f.committed.execute).toHaveBeenCalledOnce()
      expect(f.savedCommit).toHaveBeenCalledWith(resolved, { id: 'c', revision: 3 })
      expect(resolved.chapterSummary).toBe(f.original.chapterSummary)
      expect(resolved.retainedFindings).toEqual(expect.arrayContaining(f.original.retainedFindings))
      expect(events().filter(event => event.type === 'tool.result' && event.toolName === 'chapter_bridge_commit')).toEqual([expect.objectContaining({ callId: 'resolved-commit', ok: true })])
      const messages = mocks.chat.mock.calls.at(-1)![0].messages as Parameters<typeof chatType>[0]['messages']
      const nativeIndex = messages.findIndex(message => message.role === 'assistant' && message.toolCalls?.some(item => item.id === 'resolved-commit'))
      const following = messages.slice(nativeIndex + 1)
      const boundary = following.findIndex(message => message.role !== 'tool')
      const receipts = following.slice(0, boundary < 0 ? following.length : boundary).filter(message => message.role === 'tool')
      expect(receipts.map(message => message.toolCallId)).toEqual(['resolved-commit'])
      expect(messages.some(message => message.role === 'tool' && typeof message.content === 'string' && message.content.includes('A current prose error remains'))).toBe(true)
      expect(messages[nativeIndex]).toMatchObject({ role: 'assistant', toolCalls: [{ id: 'resolved-commit', name: 'chapter_bridge_commit', arguments: JSON.stringify(resolved) }] })
      expect(messages.filter(message => message.role === 'assistant').flatMap(message => message.toolCalls ?? []).map(item => item.id)).toEqual(['explicit-review', 'resolved-commit'])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } finally { logger.mockRestore(); f.restore() }
  })
  it('rechecks the new revision after a real quality effect instead of treating its tool name as a repeat', async () => {
    const f = await lateCandidateCommitFixture()
    f.setState({ ready: false, continuity: 'missing', quality: 'missing', requiredTools: [
      { name: 'continuity_validate', args: { compilationId: 'comp' } }, { name: 'quality_analyze', args: { compilationId: 'comp' } }] })
    let checks = 0
    vi.mocked(f.checked.execute).mockImplementation(async () => { checks++; f.reviewed();
      f.setState({ continuity: 'complete', ready: checks > 1, requiredTools: checks === 1 ? [{ name: 'quality_analyze', args: { compilationId: 'comp' } }] : [] })
      return { output: 'The actual saved body and candidate are checked.', reviewCompleted: true } })
    const quality = tool('quality_analyze', async () => {
      f.chapter.revision++; f.chapter.content += ' The seal holds.'; Object.assign(mocks.chapters[0], f.chapter)
      f.setState({ continuity: 'missing', quality: 'complete', ready: false, requiredTools: [{ name: 'continuity_validate', args: { compilationId: 'comp' } }] })
      return { output: 'One genuine quality repair saved a new revision.', reviewCompleted: true }
    })
    mocks.tools.push(quality)
    try {
      queue(response('', [...withExplicitChecks(call('original-commit', 'chapter_bridge_commit', JSON.stringify(f.original)), 'continuity_validate', 'quality_analyze', 'continuity_validate')]), response('The chapter is complete.'))
      await run('写下一章')
      expect(f.checked.execute).toHaveBeenCalledTimes(2); expect(quality.execute).toHaveBeenCalledOnce(); expect(f.committed.execute).toHaveBeenCalledOnce()
      expect(f.chapter.revision).toBe(4)
      const calls = events().filter(event => event.type === 'tool.call').filter(event => event.toolName === 'continuity_validate')
      expect(new Set(calls.map(event => event.callId)).size).toBe(2)
    } finally { f.restore() }
  })
  it.each(['after-result-before-checkpoint', 'after-deferred-before-message'] as const)('resumes the authenticated saved report after %s without repeating its CHECK or original COMMIT', async gap => {
    const f = await lateCandidateCommitFixture(); f.reviewed()
    const prompt = '修改第一章', taskSpec = buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt })
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 1, chapterId: 'c' }], titleAndBodyOnly: false, repairAuthorized: true }
    mocks.currentOriginal = { prompt, taskSpec }
    const pending = { compilationId: 'comp', chapterId: 'c', revision: 3, toolName: 'continuity_validate' as const, callId: 'commit_review_saved' }
    const checkpoint = { version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: Date.now() - 1000,
      activeExecutionMs: 100, stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 20, tokenBudget: 10000,
      writeProgress: 1, writeBaseline: 0, readProgress: 1, readBaseline: 0, progressSignatures: [],
      consumedReviewDecisionFeedback: ['b'.repeat(64)], reviewAttempts: ['original-paid-check'], pendingReviews: gap === 'after-result-before-checkpoint' ? [pending] : [], toolRestrictions: [] }
    const atTime = new Date(Date.now() - 500), bodies: AgentStreamEventBody[] = [
      { type: 'tool.call', messageId: 'interrupted', callId: 'original-commit', toolName: 'chapter_bridge_commit', title: '提交', args: f.original },
      { type: 'tool.call', messageId: 'interrupted', callId: pending.callId, toolName: 'continuity_validate', title: '核验', args: { compilationId: 'comp' } },
      { type: 'tool.result', messageId: 'interrupted', callId: pending.callId, toolName: 'continuity_validate', ok: true, summary: '原独立报告已保存', durationMs: 1 },
      ...(gap === 'after-deferred-before-message' ? [{ type: 'tool.deferred' as const, messageId: 'interrupted', callId: 'original-commit', toolName: 'chapter_bridge_commit',
        execution: 'not_dispatched' as const, reason: '新意见交回写者' }] : []),
    ]
    bodies.forEach((body, index) => mocks.runEvents.push({ id: 'saved-' + index, runId: 'run', seq: index + 1, type: body.type,
      payload: { ...body, runId: 'run', seq: index + 1, ts: atTime.toISOString() }, createdAt: atTime }))
    mocks.update.mockResolvedValueOnce({ taskSpec, currentTurn: 1, startedAt: new Date(checkpoint.runStartedAt),
      usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10, checkpoint } })
    if (gap === 'after-result-before-checkpoint') mocks.completedRequests.mockResolvedValue([pending])
    try {
      queue(response('', [call('resumed-commit', 'chapter_bridge_commit', JSON.stringify(f.original))]), response('Saved chapter complete.'))
      await executeAgentRun({ runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: '继续', resume: true })
      expect(f.checked.execute).not.toHaveBeenCalled(); expect(f.committed.execute, JSON.stringify(events().filter(event => ['tool.call', 'tool.result', 'tool.deferred', 'error'].includes(event.type)))).toHaveBeenCalledOnce()
      expect(events().filter(event => event.type === 'tool.call' && event.toolName === 'continuity_validate')).toHaveLength(0)
      expect(mocks.runEvents.filter(event => event.type === 'tool.call' && (event.payload as { callId?: string }).callId === 'original-commit')).toHaveLength(1)
      expect(mocks.runEvents.filter(event => event.type === 'tool.result' && (event.payload as { callId?: string }).callId === 'original-commit')).toHaveLength(0)
      expect(mocks.runs.get('run')?.usage, JSON.stringify(mocks.runs.get('run')?.usage)).toMatchObject({ checkpoint: { consumedReviewDecisionFeedback: ['b'.repeat(64)], reviewAttempts: ['original-paid-check'] } })
      expect(((mocks.runs.get('run')?.usage as { checkpoint?: { pendingReviews?: unknown[] } })?.checkpoint?.pendingReviews ?? [])).toEqual([])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    } finally { f.restore() }
  })
  it('leaves an ordinary separate review task on its original single-tool path', async () => {
    const f = await lateCandidateCommitFixture()
    try {
      queue(response('', [call('separate-review', 'continuity_validate', JSON.stringify({ compilationId: 'comp' }))]), response('Review complete.'))
      await run('检查当前章节')
      expect(f.checked.execute).toHaveBeenCalledOnce(); expect(commitEffect(f.committed)).not.toHaveBeenCalled()
    } finally { f.restore() }
  })
})


it.each(['paid', 'cache', 'cache-unknown'] as const)('feeds a real successful handler journal into the completed reader: %s', async scenario => {
  const originals = await import('../../api/lib/agent/original-request.js')
  const actualReader = await vi.importActual<typeof import('../../api/lib/agent/review-request-recovery.js')>('../../api/lib/agent/review-request-recovery.js')
  const chapter = mocks.chapters[0]; chapter.revision = 3
  const journal: Array<{ id: string; runId: string; seq: number; type: string; payload: AgentStreamEventBody; createdAt: Date }> = []
  const bus = { emit: (payload: AgentStreamEventBody) => journal.push({ id: String(journal.length + 1), runId: 'run', seq: journal.length + 1,
    type: payload.type, payload, createdAt: new Date(1000 + journal.length * 100) }) }
  const check = tool('quality_analyze', async () => {
    const { record } = beginTextRequest('actual-quality-usage'); record.status = 'terminal'; record.billingKnown = true
    return { output: 'The complete quality report remains available.', reviewOutcome: 'decision_required' }
  })
  const first = await handleToolCall(call('paid-source', check.name, '{"chapterId":"c","compilationId":"comp"}'), [check], context(), bus, 'message', 'run')
  expect(first.reviewRequestFinished).toMatchObject({ chapterId: 'c', revision: 3, usageIds: ['actual-quality-usage'] })
  if (scenario !== 'paid') {
    vi.mocked(check.execute).mockResolvedValue({ output: 'The exact current owned report was reused.', reviewOutcome: 'decision_required' })
    const cached = await handleToolCall(call('cache-check', check.name, '{"chapterId":"c","compilationId":"comp"}'), [check], context(), bus, 'message', 'run')
    expect(cached.reviewRequestFinished).toBeUndefined()
  }
  const report = { id: 'quality', runId: 'run', deterministicMetrics: { criticResponse: { callId: 'paid-source' } } }
  const usage = [{ id: 'actual-quality-usage', createdAt: new Date(journal[0].createdAt.getTime() + 1), durationMs: 0,
    usageSource: 'reported', billingStatus: 'settled', requestTokens: 12, responseTokens: 8, creditChargeMilli: 1, reservedCreditMilli: 0 }]
  if (scenario === 'cache-unknown') usage.push({ ...usage[0], id: 'unresolved-current-call', usageSource: 'unknown', billingStatus: 'pending_usage', createdAt: new Date(journal[2].createdAt.getTime() + 1) })
  mocks.reviewReadiness.mockResolvedValue({ ...readiness('missing', 'complete'), ready: false, qualityReportId: 'quality',
    decisionBinding: { contentHash: runtimeJson({ content: chapter.content }).hash, continuityBinding: '', qualityReportId: 'quality', qualityReportHash: null } })
  const spies = [vi.spyOn(originals, 'readOriginalTaskRequest').mockResolvedValue({ taskId: 'task', spec: { scope: { novelId: 'novel', chapterIds: ['c'] } } } as never),
    vi.spyOn(originals, 'originalTaskRunIds').mockResolvedValue(['run'])]
  const db = { agentRun: { findFirst: async () => ({ id: 'run' }) }, agentProviderAttempt: { count: async () => 0 },
    chapter: { findFirst: async () => chapter }, storyCompilation: { findFirst: async () => ({ validation: {} }) }, chapterQualityReport: { findFirst: async () => report },
    agentRunEvent: { findMany: async ({ where }: { where: { payload?: { equals: string }; OR?: Array<{ payload: { equals: string } }> } }) =>
      journal.filter(row => { const payload = row.payload; return 'callId' in payload && (where.payload ? payload.callId === where.payload.equals : where.OR?.some(value => payload.callId === value.payload.equals)) }) },
    aiUsageLog: { findMany: async ({ where }: { where: { createdAt: { gte: Date; lte: Date } } }) => usage.filter(row => row.createdAt >= where.createdAt.gte && row.createdAt <= where.createdAt.lte) } }
  const pending = { callId: scenario === 'paid' ? 'paid-source' : 'cache-check', toolName: 'quality_analyze' as const, chapterId: 'c', compilationId: 'comp', revision: 3 }
  try {
    expect(await actualReader.readCompletedReviewRequestRecovery(db as never, context(), [pending])).toEqual(scenario === 'cache-unknown' ? [] : [pending])
    const observed = scenario === 'paid' ? ['actual-quality-usage'] : []
    expect(await actualReader.readCompletedReviewRequestRecovery(db as never, context(), [pending], observed)).toEqual(scenario === 'cache-unknown' ? [] : [pending])
    expect(await actualReader.readCompletedReviewRequestRecovery(db as never, context(), [pending], [...observed, 'unmatched-nested-request'])).toEqual([])
  } finally { spies.forEach(spy => spy.mockRestore()) }
})
it('does not add a length reminder or compact when normal requests exceed the old warning level', async () => {
  const { assembleContext } = await import('../../api/lib/agent/context.js')
  mocks.modelRuntime.mockResolvedValue({ ...await mocks.modelRuntime(), contextWindowTokens: 258000 })
  vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [{ role: 'user', content: '文'.repeat(180000) }],
    skillRoute: null, availableSkillVersions: [], timings: {} })
  queue(response('收到。'))
  await run()
  expect(mocks.chat).toHaveBeenCalledOnce()
  const [request] = mocks.chat.mock.calls[0]
  expect(request.messages.some(message => typeof message.content === 'string' && message.content.includes('对话已较长'))).toBe(false)
  expect(events().filter(event => event.type === 'context.compaction')).toHaveLength(0)
})

describe('legacy semantic context compaction', () => {
  const original = '请核对上次讨论留下的任务限制。'
  const quote = '暂不修改章节。'
  const history = quote + '旧'.repeat(78_000)
  const optionalExcerpt = '可'.repeat(152_000)
  const request = { runId: 'run', sessionId: 'session', userId: 'user', novelId: 'novel', chapterId: 'c', mode: 'build', prompt: original } as const
  const nativeCall = call('recent-pair')
  const modelOutput = JSON.stringify({ notes: [{ source: 1, quote }] })
  const seedCompactionContext = (authorMessage = original) => vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [
    { role: 'assistant', content: history, historySourceId: 'older-message:text' },
    { role: 'user', content: optionalExcerpt, sessionReadingMaterial: true },
    { role: 'user', content: authorMessage },
    { role: 'assistant', content: null, toolCalls: [nativeCall] },
    { role: 'tool', toolCallId: nativeCall.id, content: 'recent result' },
  ], skillRoute: null, availableSkillVersions: [], timings: {} })
  const seedCompactionRuntime = async () => {
    const runtime = { ...await mocks.modelRuntime(), contextWindowTokens: 258_000, maxOutputTokens: 8192, modelConfigId: 'config-a',
      modelConfigRevision: 4, reasoningEffort: 'high', reasoningEfforts: ['low', 'high'], baseUrl: 'https://fixed.invalid/v1', apiKey: 'synthetic' }
    mocks.modelRuntime.mockResolvedValue(runtime)
    return runtime
  }
  const prepared = async (options: Parameters<typeof chatType>[0], billingStatus = 'settled', completionTokens: number | null = 6) => {
    const receipt = { ...options.usageLog, id: 'semantic-receipt', billingStatus: 'prepared', usageSource: 'prepared', requestTokens: 27,
      responseTokens: completionTokens, reservedCreditMilli: 0 }
    mocks.contextCompactionReceipts.push(receipt)
    await options.beforeProviderDispatch?.(receipt.id)
    options.onUsage?.({ promptTokens: 27, completionTokens, totalTokens: 27 + (completionTokens ?? 0) })
    Object.assign(receipt, { billingStatus, usageSource: completionTokens === null ? 'unknown' : 'reported' })
    return receipt
  }
  const resume = () => executeRealAgentRun({ ...request, resume: true, eventStartSeq: Math.max(...mocks.runEvents.map(event => event.seq)) })
  const digests = () => mocks.persist.mock.calls.flatMap(([data]) => (data.create?.parts ?? []).flatMap((part: { historyDigest?: unknown }) =>
    part.historyDigest ? [part.historyDigest] : []))

  it.each([
    ['人物在哪里？', '人物停在渡口。'],
    ['接下来这一场把地点放在北岸。', '接下来的场景会放在北岸。'],
    ['先给这一章取两个备选名，然后继续。', '备选名是《纸灯》和《渡口夜色》。'],
  ])('streams a live reply for %s before optional context compaction when the request fits', async (question, firstSentence) => {
    const { prisma } = await import('../../api/lib/prisma.js')
    const runtime = await seedCompactionRuntime()
    mocks.modelRuntime.mockResolvedValue({ ...runtime, contextWindowTokens: 200_000, maxOutputTokens: 4096 })
    const longHistory = quote + '旧'.repeat(180_000)
    vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [
      { role: 'assistant', content: longHistory, historySourceId: 'older-message:text' },
      { role: 'user', content: original },
    ], skillRoute: null, availableSkillVersions: [], timings: {} })
    vi.mocked(prisma.agentQueuedRequest.findMany).mockResolvedValueOnce([{ id: 'live-author-question', payload: {
      sessionId: 'session', novelId: 'novel', mode: 'build', prompt: question,
    } }] as never)
    mocks.chat.mockImplementationOnce(async options => {
      expect(options.briefAuthorReply).toBe(true)
      expect(options.semanticCompaction).toBeUndefined()
      expect(options.messages).toContainEqual(expect.objectContaining({ role: 'assistant', content: longHistory }))
      expect(JSON.stringify(options.messages)).toContain(question)
      const measurement = events().filter(event => event.type === 'context.usage').at(-1)
      if (measurement?.type !== 'context.usage') throw new Error('No context measurement')
      expect(measurement.estimatedTokens).toBeGreaterThan(measurement.compactAtTokens)
      options.onChunk?.({ type: 'text-delta', delta: firstSentence })
      expect(events()).toContainEqual(expect.objectContaining({ type: 'text.delta', messageId: expect.stringMatching(/^live-reply-/), delta: firstSentence }))
      expect(events().some(event => event.type === 'text.final' && event.messageId.startsWith('live-reply-'))).toBe(false)
      return response(firstSentence)
    }).mockImplementation(async options => {
      if (!options.semanticCompaction) return response('已核对。')
      await prepared(options)
      return response(modelOutput)
    })
    await run(original)
    expect(events().filter(event => event.type === 'run.started')).toHaveLength(1)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('dispatches once to the admitted model, preserves the original author and native pair, and records usage and the digest', async () => {
    const runtime = await seedCompactionRuntime()
    seedCompactionContext()
    mocks.chat.mockImplementation(async options => {
      if (!options.semanticCompaction) return response('收到。')
      await prepared(options)
      return response(modelOutput)
    })
    await run(original)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    const [summary, mainRequest] = mocks.chat.mock.calls.map(([input]) => input)
    expect(summary).toMatchObject({ semanticCompaction: true, tools: [], model: runtime.modelName, provider: runtime.provider,
      providerBaseUrl: runtime.baseUrl, providerApiKey: runtime.apiKey, physicalRouteId: runtime.modelConfigId, maxOutputTokens: 8192,
      semanticCompactionEvidence: { modelConfigId: runtime.modelConfigId, modelConfigRevision: 4, ownerSeq: 1, ownerHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
      usageLog: { agentRunId: 'run', userId: 'user', novelId: 'novel', chapterId: 'c', action: 'agentContextCompaction', turn: 1 } })
    expect(summary.messages.map(message => message.role)).toEqual(['system', 'user'])
    expect(summary.messages[1].content).toContain(quote)
    expect(summary.messages[1].content).not.toContain(original)
    expect(summary.messages[1].content).not.toContain('recent result')
    expect(mainRequest.messages).toEqual(expect.arrayContaining([{ role: 'user', content: original },
      { role: 'assistant', content: null, toolCalls: [nativeCall] }, { role: 'tool', toolCallId: nativeCall.id, content: 'recent result' }]))
    expect(mainRequest.messages).toContainEqual(expect.objectContaining({ role: 'user', content: expect.stringContaining(`[older-message] ${quote}`) }))
    expect(mainRequest.messages.some(message => message.content === history || message.content === optionalExcerpt)).toBe(false)
    expect(digests()).toEqual([expect.objectContaining({ sourceIds: ['older-message:text'], notes: [{ source: 1, quote }] })])
    expect(events().filter(event => event.type === 'context.compaction')).toEqual([
      expect.objectContaining({ state: 'running' }), expect.objectContaining({ state: 'completed' }),
    ])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', usage: { promptTokens: 37, completionTokens: 6, totalTokens: 43 } })
  })

  it.each(['malformed', 'length', 'too-long', 'tool-calls'] as const)('uses deterministic context after a billed %s summary', async scenario => {
    await seedCompactionRuntime()
    seedCompactionContext()
    mocks.chat.mockImplementation(async options => {
      if (!options.semanticCompaction) return response('收到。')
      await prepared(options)
      if (scenario === 'length') return { ...response(modelOutput), finishReason: 'length' }
      if (scenario === 'tool-calls') return response(modelOutput, [call('ignored-semantic-tool')])
      return response(scenario === 'too-long' ? '旧'.repeat(31_000) : '{"invented":true}')
    })
    await run(original)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    const mainRequest = mocks.chat.mock.calls[1][0]
    expect(mainRequest.messages).toContainEqual({ role: 'assistant', content: history, historySourceId: 'older-message:text' })
    expect(mainRequest.messages.some(message => message.content === optionalExcerpt)).toBe(false)
    expect(digests()).toEqual([])
    expect(mocks.tools[0].execute).not.toHaveBeenCalled()
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded', usage: { totalTokens: 43 } })
  })

  it('does not dispatch compaction when its reserved usage would exceed the explicit budget', async () => {
    await seedCompactionRuntime()
    seedCompactionContext()
    queue(response('收到。'))
    await run(original, 80_000)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.chat.mock.calls[0][0]).not.toHaveProperty('semanticCompaction')
    expect(digests()).toEqual([])
  })

  it.each(['matched', 'missing', 'changed'] as const)('requires the saved BYOK admission and exact revision (%s)', async state => {
    const runtime = await seedCompactionRuntime()
    const customRuntime = { ...runtime, tier: 'custom', modelConfigId: undefined, modelConfigRevision: undefined, customModelRevision: 4, multiplierBps: 0 }
    mocks.modelRuntime.mockResolvedValue(customRuntime)
    const customModelId = 'owned-custom'
    mocks.customModel = { id: customModelId, revision: 4, enabled: true, ownerUserId: request.userId }
    seedAdmission(original, request.chapterId)
    Object.assign(mocks.runs.get('run')!, { modelTier: 'custom', customModelId,
      startRequest: { prompt: original, ...(state !== 'missing' && { customModelAdmission: { id: customModelId, revision: state === 'matched' ? 4 : 3 } }) } })
    seedCompactionContext()
    mocks.chat.mockImplementation(async options => {
      if (!options.semanticCompaction) return response('收到。')
      await prepared(options)
      return response(modelOutput)
    })
    await executeRealAgentRun({ ...request, modelTier: 'custom', customModelId })
    expect(mocks.chat).toHaveBeenCalledTimes(state === 'matched' ? 2 : 1)
    expect(mocks.chat.mock.calls.at(-1)?.[0]).toMatchObject({ model: customRuntime.modelName, usageLog: { modelTier: 'custom' } })
    if (state === 'matched') {
      expect(mocks.chat.mock.calls[0][0]).toMatchObject({ semanticCompaction: true,
        semanticCompactionEvidence: { modelConfigId: customModelId, modelConfigRevision: 4 } })
      expect(digests()).toHaveLength(1)
    } else expect(digests()).toEqual([])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it.each(['AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_QUOTA_EXCEEDED', 'CREDITS_EXHAUSTED'])(
    'continues with the original rule-based progression and one compaction animation after %s',
    async code => {
      await seedCompactionRuntime()
      seedCompactionContext()
      mocks.chat.mockImplementation(async options => {
        if (!options.semanticCompaction) return response('收到。')
        if (code !== 'CREDITS_EXHAUSTED') await prepared(options)
        throw new DataAccessError(502, code, 'fixture')
      })
      await run(original)
      expect(mocks.chat).toHaveBeenCalledTimes(2)
      expect(mocks.chat.mock.calls[0][0]).toMatchObject({ semanticCompaction: true, singlePhysicalRequest: true })
      const ordinary = mocks.chat.mock.calls[1][0].messages
      expect(ordinary.some(message => message.content === optionalExcerpt)).toBe(false)
      expect(ordinary).toContainEqual({ role: 'user', content: original })
      expect(ordinary).toContainEqual({ role: 'tool', toolCallId: nativeCall.id, content: 'recent result' })
      const compactions = events().filter(event => event.type === 'context.compaction')
      expect(compactions).toMatchObject([{ state: 'running' }, { state: 'completed' }])
      expect(compactions[0].messageId).toBe(compactions[1].messageId)
      expect(digests()).toEqual([])
      expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
    },
  )

  it('keeps exact history recovery pointers when deterministic context is still over the hard limit', async () => {
    await seedCompactionRuntime()
    const authorMessage = original + '原'.repeat(151_000)
    seedCompactionContext(authorMessage)
    mocks.chat.mockImplementation(async options => {
      if (!options.semanticCompaction) return response('收到。')
      await prepared(options)
      return response('malformed summary')
    })
    await run(original)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    const mainMessages = mocks.chat.mock.calls[1][0].messages
    expect(mainMessages).toContainEqual({ role: 'user', content: authorMessage })
    expect(mainMessages).toContainEqual(expect.objectContaining({ role: 'user', content: expect.stringContaining('消息 ID]\nolder-message') }))
    expect(mainMessages.some(message => message.content === history)).toBe(false)
    expect(digests()).toEqual([])
  })

  it('continues ordinary BYOK work with the original pending summary receipt and the tool result received meanwhile', async () => {
    const runtime = await seedCompactionRuntime()
    const customModelId = 'owned-custom'
    mocks.modelRuntime.mockResolvedValue({ ...runtime, tier: 'custom', modelConfigId: undefined, modelConfigRevision: undefined,
      customModelRevision: 4, multiplierBps: 0 })
    mocks.customModel = { id: customModelId, revision: 4, enabled: true, ownerUserId: request.userId }
    seedAdmission(original, request.chapterId)
    Object.assign(mocks.runs.get('run')!, { modelTier: 'custom', customModelId,
      startRequest: { prompt: original, customModelAdmission: { id: customModelId, revision: 4 } } })
    seedCompactionContext()
    mocks.chat.mockImplementation(async options => {
      if (!options.semanticCompaction) return response('收到。')
      await prepared(options, 'pending_usage', null)
      const { getRunEventBus } = await import('../../api/lib/agent/events.js')
      getRunEventBus('run')!.emit({ type: 'tool.result', callId: 'late-read', messageId: 'previous-turn', toolName: 'chapter_read',
        ok: true, summary: '晚到的第五章回执', durationMs: 500 })
      throw new TypeError('synthetic interrupted summary')
    })
    await executeRealAgentRun({ ...request, modelTier: 'custom', customModelId })
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    const main = mocks.chat.mock.calls[1][0]
    expect(main).not.toHaveProperty('semanticCompaction')
    expect(main.messages.filter(message => JSON.stringify(message.content).includes('晚到的第五章回执'))).toHaveLength(1)
    expect(mocks.contextCompactionReceipts).toMatchObject([{ id: 'semantic-receipt', billingStatus: 'pending_usage' }])
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('collects arrivals before ordinary dispatch even when an optional summary leaves the final size unchanged', async () => {
    const { prisma } = await import('../../api/lib/prisma.js')
    const { getRunEventBus } = await import('../../api/lib/agent/events.js')
    const runtime = await seedCompactionRuntime()
    mocks.modelRuntime.mockResolvedValue({ ...runtime, contextWindowTokens: 200_000, maxOutputTokens: 4096 })
    vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [
      { role: 'assistant', content: quote + '旧'.repeat(180_000), historySourceId: 'older-message:text' },
      { role: 'user', content: original },
    ], skillRoute: null, availableSkillVersions: [], timings: {} })
    const ordinary: string[] = []
    mocks.chat.mockImplementation(async options => {
      if (!options.semanticCompaction) {
        ordinary.push(JSON.stringify(options.messages))
        return response('收到。')
      }
      await prepared(options)
      vi.mocked(prisma.agentQueuedRequest.findMany).mockResolvedValueOnce([{ id: 'arrived', payload: {
        sessionId: 'session', novelId: 'novel', mode: 'build', prompt: '请沿用银色怀表。' } }] as never)
      getRunEventBus('run')!.emit({ type: 'tool.result', callId: 'arrived-receipt', messageId: 'owned-turn',
        toolName: 'chapter_read', ok: true, summary: '迟到的渡口原稿', durationMs: 50 })
      return response('invalid optional summary')
    })
    await run(original)
    expect(ordinary[0]).toContain('请沿用银色怀表。')
    expect(ordinary[0]?.match(/迟到的渡口原稿/g)).toHaveLength(1)
    expect(mocks.chat.mock.calls.filter(([options]) => options.semanticCompaction)).toHaveLength(1)
    expect(events().at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })

  it('keeps partial usage through an unknown result, waits on Continue, and never resends the original summary', async () => {
    await seedCompactionRuntime()
    seedCompactionContext()
    mocks.chat.mockImplementationOnce(async options => {
      await prepared(options, 'pending_usage', null)
      throw new TypeError('synthetic incomplete transport')
    })
    await run(original)
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused', usage: { totalTokens: 27 } })
    expect(events().filter(event => event.type === 'context.compaction')).toMatchObject([{ state: 'running' }, { state: 'completed' }])
    expect(digests()).toEqual([])
    await resume()
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused', usage: { totalTokens: 27 } })
    Object.assign(mocks.contextCompactionReceipts[0], { responseTokens: 6, usageSource: 'reported', billingStatus: 'settled' })
    seedCompactionContext()
    queue(response('收到。'))
    await resume()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    expect(mocks.chat.mock.calls[1][0]).not.toHaveProperty('semanticCompaction')
    expect(mocks.runs.get('run')).toMatchObject({ status: 'completed', usage: { promptTokens: 37, completionTokens: 6, totalTokens: 43 } })
  })

  it('keeps billed usage and discards a result observed after cancellation', async () => {
    await seedCompactionRuntime()
    seedCompactionContext()
    mocks.chat.mockImplementationOnce(async options => {
      expect(options.signal?.aborted).toBe(false)
      await prepared(options)
      const { getActiveRun } = await import('../../api/lib/agent/active-runs.js')
      getActiveRun('run')!.controller.abort()
      expect(options.signal?.aborted).toBe(true)
      return response(modelOutput)
    })
    await run(original)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(digests()).toEqual([])
    expect(mocks.runs.get('run')).toMatchObject({ status: 'paused', usage: { totalTokens: 33 } })
  })

  it('does not publish a summary or overwrite the newer owner after the original owner loses the run', async () => {
    await seedCompactionRuntime()
    seedCompactionContext()
    mocks.chat.mockImplementationOnce(async options => {
      await prepared(options)
      const owner = mocks.runEvents.find(event => event.type === 'run.started')!
      const seq = Math.max(...mocks.runEvents.map(event => event.seq)) + 1
      mocks.runEvents.push({ ...owner, seq, payload: { ...owner.payload, seq } })
      return response(modelOutput)
    })
    await run(original)
    expect(mocks.chat).toHaveBeenCalledOnce()
    expect(digests()).toEqual([])
    expect(events().some(event => event.type === 'context.compaction' && event.state === 'completed')).toBe(false)
    expect(mocks.runs.get('run')).toMatchObject({ status: 'running', usage: { totalTokens: 0 } })
    expect(mocks.contextCompactionReceipts[0]).toMatchObject({ billingStatus: 'settled', requestTokens: 27, responseTokens: 6 })
  })

  it('discards the summary and refreshes the main model after the admitted model changes', async () => {
    const runtime = await seedCompactionRuntime()
    mocks.modelRuntime.mockResolvedValueOnce(runtime).mockResolvedValue({ ...runtime, modelName: 'new-main', reasoningEffort: 'low' })
    seedCompactionContext()
    mocks.chat.mockImplementation(async options => {
      if (!options.semanticCompaction) return response('收到。')
      await prepared(options)
      Object.assign(mocks.runs.get('run')!, { modelTier: 'speed', customModelId: null, reasoningEffort: 'low' })
      mocks.configurationChanges.push({ response: { appliesToRun: true } })
      return response(modelOutput)
    })
    await run(original)
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    const [summary, mainRequest] = mocks.chat.mock.calls.map(([input]) => input)
    expect(summary).toMatchObject({ model: runtime.modelName, reasoningEffort: 'high' })
    expect(mainRequest).toMatchObject({ model: 'new-main', reasoningEffort: 'low' })
    expect(mainRequest.messages).toContainEqual({ role: 'assistant', content: history, historySourceId: 'older-message:text' })
    expect(digests()).toEqual([])
  })
})

it('holds one weighted supplier across real Agent tool roundtrips until its final reply', async () => {
  const secret = await import('../../api/lib/secret-box.js')
  const decrypt = vi.spyOn(secret, 'decryptSecret').mockReturnValue('weighted-loop-key')
  const draw = vi.spyOn(Math, 'random').mockReturnValue(0.8)
  try {
    mocks.modelRuntime.mockResolvedValue({ ...await mocks.modelRuntime(), apiKey: 'primary-key', baseUrl: 'https://primary.invalid/v1', reasoningEffort: 'high', contextWindowTokens: 258000,
      weightedRoutes: { primaryWeight: 0, candidates: [{ id: 'loop-relay', label: 'relay', weight: 100, provider: 'relay-provider', modelName: 'arbitrary-loop-alias',
        baseUrl: 'https://loop.invalid/v1', apiKeyCiphertext: 'encrypted' }] } } as Awaited<ReturnType<typeof import('../../api/lib/credits.js').getModelTierRuntime>>)
    queue(response('', [call('weighted-read')]), response('当前章节已读取。'))
    await run()
    expect(mocks.tools[0].execute).toHaveBeenCalledOnce()
    expect(mocks.chat).toHaveBeenCalledTimes(2)
    const samples = mocks.runEvents.map(event => event.payload).filter(event => event.type === 'context.usage')
    expect(samples).toHaveLength(2)
    expect(samples).toEqual(Array(2).fill(expect.objectContaining({ contextWindowTokens: 258000, compactAtTokens: 228000 })))
    expect(samples[1].estimatedTokens).toBeGreaterThan(samples[0].estimatedTokens)
    expect(draw).toHaveBeenCalledOnce()
    for (const [request] of mocks.chat.mock.calls) expect(request).toMatchObject({ provider: 'relay-provider', model: 'arbitrary-loop-alias',
      providerBaseUrl: 'https://loop.invalid/v1', providerApiKey: 'weighted-loop-key', weightedRoute: { source: 'candidate', candidateId: 'loop-relay' },
      usageLog: { modelTier: 'speed', multiplierBps: 12000 } })
  } finally { draw.mockRestore(); decrypt.mockRestore() }
})

it.each([32768, 65536])('sends an output allowance that fits the measured input without lowering the 228k trigger (configured %i)', async output => {
  const previous = env.aiTextMaxOutputTokens
  env.aiTextMaxOutputTokens = output
  try {
    mocks.modelRuntime.mockResolvedValue({ ...await mocks.modelRuntime(), contextWindowTokens: 258000, maxOutputTokens: output })
    vi.mocked(assembleContext).mockResolvedValueOnce({ messages: [{ role: 'user', content: '文'.repeat(220000) }],
      skillRoute: null, availableSkillVersions: [], timings: {} })
    queue(response('收到。'))
    await run()
    expect(mocks.chat).toHaveBeenCalledOnce()
    const sample = events().find(event => event.type === 'context.usage')
    expect(sample).toMatchObject({ contextWindowTokens: 258000, compactAtTokens: 228000 })
    expect(mocks.chat.mock.calls[0][0].maxOutputTokens).toBe(258000 - 12900 - sample!.estimatedTokens)
    expect(events().some(event => event.type === 'context.compaction')).toBe(false)
  } finally { env.aiTextMaxOutputTokens = previous }
})
