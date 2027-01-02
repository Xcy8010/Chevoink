import { missionBridge } from './mission-storage.js'
import { creativeBridge, type CreativeBridge } from './creative-storage.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { isDeepStrictEqual } from 'node:util'
import { writingAttachmentMeta } from './writing-attachments.js'
import { randomUUID } from 'node:crypto'
import { readTaskState } from './task-watch.js'
import { queryReadTools } from './read-policy.js'
import { accountResult, accountToolsAllowed, type AccountIntent, type AccountResult } from './account-context.js'
import { owned, readableAssets, visible } from './catalog-access.js'
import { readLibrary, sessionsWhere, pageSize, type LibraryPage } from './library.js'
import type { LibraryQuery } from './catalog-query.js'
import { reader } from './read-scope.js'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import { readChapter, type Passage, type Reading, type TaskBrief, type TaskQuery } from './reading.js'
import type { Prisma, PrismaClient } from '@prisma/client'
import type { InkAction, InkReply, InkResult, InkTarget } from '../../../shared/contracts/ink-assistant.js'
import type { StartAgentLoopRunRequest } from '../../../shared/contracts/agent-events.js'
import type { CreditAccountSummary } from '../../../shared/contracts/credits.js'
import { type Plan } from './allowance.js'
import type { CardOffer, Delivery } from './store.js'
import type { Readable, ReadSet } from './history.js'

export type StudioAction = Extract<InkAction, { kind: 'delegate' | 'cover' | 'search' }>
export type Status = 'queued' | 'running' | 'done' | 'withdrawn' | 'attention' | 'approval' | 'pending' | 'changed' | 'question' | 'uncreated' | 'held'
export type StudioState = Status | 'paused' | 'failed' | { kind: 'approval' | 'question'; key: string }
export const verificationRequired = '要使用创作区的功能，得先在账号设置里验证手机号。我们还可以在这里聊。'

// The durable executor can wait for a decision while keeping a running
// lease. Read only its open request, never the tool payload or a command
// that could accept, reject or expire an approval on the author's behalf.
export async function outstanding(db: Prisma.TransactionClient, runId: string, root: string) {
  const rows = await db.$queryRaw<{ id: string; type: string; version: string; deadline: string | null; at: Date }[]>`
    SELECT r.id, r.type, r.payload->>'version' AS version, r.payload->>'expiresAt' AS deadline, now() AS at
    FROM agent_execution_outbox r
    WHERE r.run_id = ${runId} AND r.task_root_id = ${root}
      AND r.type IN ('approval.requested', 'question.requested')
      AND NOT EXISTS (
        SELECT 1 FROM agent_execution_outbox d
        WHERE d.event_key = (CASE WHEN r.type = 'question.requested' THEN 'question-answer:' ELSE 'approval-decision:' END) || r.id
      )
    ORDER BY r.sequence DESC
  `
  // Durable version 2 questions have no deadline. They also exist briefly
  // before the executor transitions the task to waiting_question.
  const row = rows.find(r => r.type === 'question.requested' && r.version === '2' ||
    r.deadline && Date.parse(r.deadline) > r.at.getTime())
  if (row) {
    return { kind: row.type === 'question.requested' ? 'question' as const : 'approval' as const, key: row.id }
  }
}

export function ownsDraft(payload: Prisma.JsonValue, delivery: Delivery) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  if (delivery.targetRunId || delivery.newSession || delivery.attachments || delivery.contextRefs) {
    const expected = new Set([...Object.keys(queuePayload(delivery)), 'inkOrigin', delivery.targetRunId ? 'targetRunId' : 'humanAdmission'])
    if (payload.mode !== (delivery.execution ?? 'build') || Object.keys(payload).some(key => !expected.has(key))) return false
  }
  const expected = queuePayload(delivery)
  if (!isDeepStrictEqual(payload.attachments, expected.attachments) || !isDeepStrictEqual(payload.contextRefs, expected.contextRefs)) return false
  if (payload.agentWritingProtocol !== expected.agentWritingProtocol || payload.agentQuestionProtocol !== expected.agentQuestionProtocol ||
      delivery.protocol === 1 && payload.mode !== expected.mode) return false
  const stamp = payload.inkOrigin
  return !!stamp && typeof stamp === 'object' && !Array.isArray(stamp) && stamp.version === 1 && stamp.name === delivery.sender
    && stamp.newSession === delivery.newSession && stamp.supplement === (delivery.targetRunId ? true : undefined)
    && payload.targetRunId === delivery.targetRunId && payload.deliveryRunId === undefined
    && payload.clientRequestId === delivery.queueId && payload.novelId === delivery.target.novelId
    && payload.sessionId === delivery.target.sessionId && payload.prompt === delivery.prompt && payload.publicWebQuestion === delivery.query
}

export function newSessionTitle(title: string) {
  return Array.from(title.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ').trim()).slice(0, 160).join('').trim() || '新任务'
}

// Resolve once when interpreting the author's request, then check the same
// run again under the executor's row lock before writing its live message.
export async function supplementTarget(db: Prisma.TransactionClient, owner: string, target: InkTarget, expected?: string) {
  const { novelId, sessionId } = target
  const runs = await db.agentRun.findMany({
    where: { ...MAIN_RUN_FILTER, userId: owner, sessionId, novelId, engine: 'loop',
      status: { in: ['queued', 'running', 'awaiting_approval'] },
      session: { ...visible(owner), novelId, spawnedFromSessionId: null, goals: { none: { status: { notIn: ['completed', 'cancelled'] } } } } },
    select: { id: true, status: true, taskRootId: true, goalExecution: { select: { id: true } },
      scheduleRuns: { select: { id: true }, take: 1 }, incomingChildGrant: { select: { kind: true } } },
    take: 2,
  })
  const run = runs[0]
  if (runs.length !== 1 || run.status !== 'running' || run.goalExecution || run.scheduleRuns.length || run.incomingChildGrant) return null
  if (expected) {
    if (expected !== run.id) return null
    const { lockOwnedRun } = await import('../agent/runtime-common.js')
    const locked = await lockOwnedRun(db, owner, expected)
    if (locked.status !== 'running' || locked.taskRootId !== run.taskRootId ||
      locked.novelId !== novelId || locked.sessionId !== sessionId || locked.engine !== 'loop') return null
  }
  if (run.taskRootId) {
    const root = await db.agentTaskRoot.findFirst({
      where: { id: run.taskRootId, userId: owner, sessionId, novelId, status: 'active' }, select: { id: true },
    })
    if (!root || await outstanding(db, run.id, run.taskRootId)) return null
  }
  return run.id
}

export type CreditDecision = { reply: InkReply; offer?: CardOffer }
type Craft = typeof import('./craft.js')
type CommunitySend = typeof import('./community-send.js')
type AuthorModel = typeof import('./author-model.js')
type GlobalMemory = typeof import('./global-memory.js')
export interface StudioBridge {
  parallelSource?: (owner: string, target: { novelId: string; sessionId?: string }, source: import('./parallel-source.js').ParallelSource) =>
    Promise<{ data: string; version: string; readTools: string[] }>
  creative?: CreativeBridge
  missions?: import('./mission-storage.js').MissionBridge
  exportChapters?(owner: string, novelId: string, range: import('./prose-storage.js').ExportRange, sessionId?: string): Promise<import('./prose-storage.js').ExportChapters>
  readProse?(owner: string, novelId: string, orderIndex?: number | string, sessionId?: string, continuity?: 'write' | 'existing'): Promise<import('./prose-storage.js').InkProseView>
  saveProse?(owner: string, novelId: string, draft: import('./prose-storage.js').InkProseDraft, sessionId?: string): Promise<import('./prose-storage.js').InkStoredProse>
  workbenchRead?(owner: string, target: Omit<import('./workbench-input.js').WorkbenchWindow, 'stamp'>): Promise<import('./workbench-input.js').Observation>
  workbenchReview?(owner: string, request: import('./workbench-approval.js').ReviewRequest): Promise<import('./workbench-approval.js').Review>
  workbenchCommit?(owner: string, action: import('./workbench-approval.js').WorkbenchAction): Promise<import('./workbench-input.js').Saved>
  workbenchSave?(owner: string, target: import('./workbench-input.js').WorkbenchWindow, command: import('./workbench-input.js').Command): Promise<import('./workbench-input.js').Saved>
  readSettings?(owner: string, novelId: string, sessionId?: string, background?: boolean): Promise<import('./setting-storage.js').InkStoredSetting[]>
  saveSetting?(owner: string, novelId: string, draft: import('./setting-storage.js').InkSettingDraft, sessionId?: string): Promise<import('./setting-storage.js').InkStoredSetting>
  readPlans?(owner: string, novelId: string, sessionId?: string, background?: boolean): Promise<import('./plan-storage.js').InkStoredPlan[]>
  savePlan?(owner: string, novelId: string, draft: import('./plan-storage.js').InkPlanDraft, sessionId?: string): Promise<import('../agent/plan-artifacts.js').NovelPlanArtifact>
  contextRefLabels?: typeof import('../agent/context-refs.js').contextRefLabels
  contextRefs?: typeof import('../agent/context-refs.js').resolveContextRefs
  catalog?(owner: string, scope: import('./studio-catalog.js').CatalogScope): Promise<import('./studio-catalog.js').CatalogItem[] | null>
  communityReadable?(owner: string, refs: import('./community-read.js').CommunityRef[]): Promise<Set<string>>
  bindAttachments?(owner: string, items: NonNullable<StartAgentLoopRunRequest['attachments']>): Promise<NonNullable<Delivery['attachments']> | null>
  profileAvatar?(owner: string, input: import('./profile-avatar.js').ProfileAvatarInput, now: number): Promise<import('./profile-avatar.js').ProfileAvatarResult>
  renamePrivateBook?(owner: string, novelId: string, title: string, expected?: import('./book-rename.js').RenameSnapshot): Promise<import('./book-rename.js').RenamedBook>
  createBlankBook?(owner: string, title: string, approved: boolean, genre?: string): Promise<import('./blank-book.js').CreatedBook>
  communitySend?(owner: string, request: import('./community-send.js').CommunitySendRequest,
    context: Parameters<CommunitySend['runCommunitySend']>[3]): ReturnType<CommunitySend['runCommunitySend']>
  communityRead?(owner: string, request: import('./community-read.js').CommunityReadRequest, now: number): Promise<import('./community-read.js').CommunityReadResult>
  memoryAccess?(owner: string): ReturnType<GlobalMemory['memoryAccess']>
  globalMemory?(owner: string, request: import('./global-memory.js').GlobalMemoryRequest, now: number): ReturnType<GlobalMemory['globalMemoryAction']>
  authorModel?(owner: string, request: import('./author-model.js').AuthorModelRequest, context: Parameters<AuthorModel['runAuthorModel']>[3]): ReturnType<AuthorModel['runAuthorModel']>
  overview?(owner: string, request: import('./studio-overview.js').StudioOverviewRequest, now: number): Promise<import('./studio-overview.js').StudioOverviewResult>
  craft?(owner: string, request: Parameters<Craft['runCraft']>[2], context: Parameters<Craft['runCraft']>[3]): ReturnType<Craft['runCraft']>
  prepareStudy?(owner: string, offerId: string, now: number): ReturnType<Craft['prepareStudy']>
  accountAllowed(owner: string, tools: string[], approvedShelf?: import('./read-policy.js').ShelfRead): Promise<boolean>
  account(owner: string, intent: AccountIntent, now: number): Promise<AccountResult>
  access(owner: string): Promise<InkReply | null>
  plan(owner: string): Promise<Plan | null>
  readable(owner: string, batch: ReadSet): Promise<Readable>
  assertBackgroundAllowed(owner: string): Promise<void>
  progress(owner: string, novelId: string): Promise<{ chapters: number; words: number } | null>
  hasBook(owner: string, novelId: string): Promise<boolean>
  booksNamed(owner: string, title: string): Promise<string[]>
  booksWithTitles?(owner: string, titles: string[]): Promise<{ id: string; title: string }[]>
  newTarget(owner: string, novelId: string, prompt: string): Promise<InkTarget | null>
  taskState(owner: string, novelId?: string, sessionId?: string, runId?: string): ReturnType<typeof readTaskState>
  pauseRun?(owner: string, runId: string): Promise<{ stopped: boolean }>
  liveRun(owner: string, target: InkTarget): Promise<string | null>
  resumeCandidate?(owner: string, target: InkTarget): ReturnType<typeof import('./resume.js').resumeCandidate>
  lookup(owner: string, title?: string, novelId?: string): Promise<InkTarget[]>
  target(owner: string, novelId: string, sessionId: string): Promise<InkTarget | null>
  check(owner: string, now: number, requested?: boolean, scope?: 'studio' | 'dialogue'): Promise<CreditDecision | null>
  send(owner: string, delivery: Delivery, request: string): Promise<StudioState>
  inspect(owner: string, delivery: Delivery): Promise<StudioState>
  result(owner: string, delivery: Delivery): Promise<InkResult | null>
  withdraw(owner: string, delivery: Delivery): Promise<StudioState>
  redeem(owner: string, request: string, offer: CardOffer): Promise<'used' | 'changed'>
  used(owner: string, request: string, offer: CardOffer): Promise<boolean>
  chapterCurrent(owner: string, saved: { novelId: string; chapterId: string; savedAt: number }): Promise<boolean>
  chapter(owner: string, saved: { novelId: string; chapterId: string; savedAt: number }, range?: { start: number; end: number }): Promise<{ title: string; text: string } | null>
  excerpt(owner: string, novelId: string | undefined, focus: Reading): Promise<Passage | { problem: string } | undefined>
  library(owner: string, query: LibraryQuery): Promise<LibraryPage>
  tasks(owner: string, focus: TaskQuery): Promise<TaskBrief[]>
}

export function cardDecision(summary: CreditAccountSummary, now: number, requested = false, scope: 'studio' | 'dialogue' = 'studio'): CreditDecision | null {
  if (summary.suspended || summary.globallyPaused && !summary.tester?.pauseExempt) {
    return { reply: { text: '创作区暂时不能接收新任务，本条未提交。' } }
  }
  // Internal reviewers reserve dialogue capacity, independently of the writing wallet.
  if (scope === 'dialogue') return null
  const membership = summary.formalMembership
  const spendable = membership?.spendable ?? ((summary.totalRemaining ?? 0) > 0)
  if (spendable && !requested) return null
  if (!spendable && (membership && !membership.walletExhausted || !membership && (summary.reserved ?? 0) > 0)) {
    return { reply: { text: '另一项任务还占着创作额度，等它结算后再看。暂时不用重置卡。' } }
  }
  const inventory = summary.resetCards
  const reset = membership ? membership.resetsAt : summary.resetsAt
  const resetsAt = reset && Date.parse(reset) > now && (!membership?.subscriptionEndsAt || Date.parse(reset) <= Date.parse(membership.subscriptionEndsAt))
    ? reset : undefined
  const card = inventory?.availableCards.find(item => item.id === inventory.nextCardId && Date.parse(item.expiresAt) > now)
  const allowed = card && membership && inventory?.agentEnabled && membership.remainingPercent < 10 && membership.periodStartedAt && resetsAt
  const offer: CardOffer | undefined = allowed ? {
    ...(requested && { requested: true as const }), cardId: card.id, cycle: membership.periodStartedAt!, deadline: Math.min(now + 5 * 60_000, Date.parse(card.expiresAt), Date.parse(resetsAt)),
  } : undefined
  const next: Extract<NonNullable<InkReply['component']>, { kind: 'studio-limit' }>['next'] =
    offer ? ['confirm-card'] : card ? ['usage'] : summary.plan === 'ultra' ? ['packs'] : ['packs', 'upgrade']
  if (resetsAt) next.push('wait')
  const text = requested && offer ? '现在用一张重置卡吗？用完就重新计算本期创作额度，之前的余量不结转。'
    : requested && !card ? '目前没有可用的重置卡。'
    : requested && !membership ? '当前套餐还不能用重置卡。'
    : requested && !inventory?.agentEnabled ? '你还没允许我使用重置卡，可以在用量设置里开启。'
    : requested && spendable ? '创作区本期套餐额度剩余不足 10% 时，我才能帮你使用重置卡。'
    : offer ? '创作额度用完了。你还有重置卡，要现在用一张吗？新周期会从用卡时开始。'
    : card ? '这次需要创作额度。你还有重置卡，可以到用量设置里查看和使用。'
    : '创作额度已经用完了。现在没有可用的重置卡，聊天不受影响。'
  return { reply: { text, component: { kind: 'studio-limit', resetsAt, expiresAt: card?.expiresAt, next } }, offer }
}

export function taskDraft(action: StudioAction, sender: string, target: InkTarget, queueId: string): Delivery {
  // No chat history, private preferences, manuscript or file is forwarded
  // implicitly. A public keyword is supplied explicitly by the author.
  const prompt = action.kind === 'search'
    ? '请联网检索以下公开问题，核对出处并附可查看的来源。不要上传私稿或改动作品。\n' + action.query
    : action.kind === 'cover'
      ? '请为当前作品生成一张封面备选图。只返回备选，不替换或发布现有封面。\n' + action.brief
      : action.text
  return { queueId, target, sender, prompt, protocol: 1, mode: action.kind, ...(action.kind === 'search' ? { query: action.query } : {}) }
}

export function queuePayload(delivery: Delivery): StartAgentLoopRunRequest {
  return {
    clientRequestId: delivery.queueId, novelId: delivery.target.novelId, sessionId: delivery.target.sessionId,
    mode: delivery.execution ?? 'build', prompt: delivery.prompt,
    ...(delivery.protocol === 1 && { agentQuestionProtocol: 2 as const, ...(!delivery.execution && { agentWritingProtocol: 1 as const }) }),
    ...(delivery.contextRefs && { contextRefs: delivery.contextRefs }),
    ...(delivery.attachments && { attachments: writingAttachmentMeta(delivery.attachments) }),
    ...(delivery.mode === 'search' && delivery.query ? { publicWebQuestion: delivery.query } : {}),
  }
}

const targetFields = { id: true, title: true, novelId: true, novel: { select: { title: true } } } as const
type Row = { id: string; title: string; novelId: string; novel: { title: string } }
const project = (s: Row): InkTarget => ({ sessionId: s.id, novelId: s.novelId, novelTitle: s.novel.title, title: s.title })

export async function resolveReadable(db: Prisma.TransactionClient, owner: string, batch: ReadSet): Promise<Readable> {
  const own = owned(owner)
  const [books, sessions, chapters] = await Promise.all([
    batch.books.size ? db.novel.findMany({ where: { ...own, id: { in: [...batch.books] } }, select: { id: true, title: true } }) : [],
    batch.sessions.size ? db.agentSession.findMany({ where: { ...visible(owner), id: { in: [...batch.sessions] } },
      select: { id: true, novelId: true } }) : [],
    batch.chapters.size ? db.chapter.findMany({
      where: { authorId: owner, archivedAt: null, novel: own, volume: { archivedAt: null }, id: { in: [...batch.chapters] } },
      select: { id: true, novelId: true, updatedAt: true, volume: { select: { novelId: true } } },
    }) : [],
  ])
  const active = new Map(sessions.map(t => [t.id, t.novelId]))
  return {
    books: new Set(books.map(book => book.id)),
    names: new Map(books.map(book => [book.id, book.title])),
    sessions: active,
    ...(batch.assets?.size && { assets: await readableAssets(db, owner, [...batch.assets.values()], active) }),
    chapters: new Map(chapters.filter(c => c.volume.novelId === c.novelId).map(c => [c.id, { novelId: c.novelId, savedAt: c.updatedAt.getTime() }])),
  }
}

export function studioBridge(db: PrismaClient): StudioBridge {
  async function target(owner: string, novelId: string, sessionId: string) {
    const row = await reader(db).agentSession.findFirst({ where: { ...visible(owner), id: sessionId, novelId }, select: targetFields })
    return row && project(row)
  }
  function receipt(owner: string, delivery: Delivery) {
    return reader(db).agentQueuedRequest.findFirst({ where: { userId: owner, id: delivery.queueId },
      select: { status: true, sessionId: true, revision: true, runId: true, payload: true, updatedAt: true } })
  }
  async function supplementMessage(owner: string, delivery: Delivery) {
    const { novelId, sessionId } = delivery.target
    return reader(db).agentMessage.findFirst({
      where: { id: 'live-' + delivery.queueId, sessionId, runId: delivery.targetRunId, role: 'user',
        parts: { equals: [{ type: 'text', text: delivery.prompt }] },
        run: { ...MAIN_RUN_FILTER, userId: owner, novelId, engine: 'loop', session: visible(owner) } },
      select: { createdAt: true },
    })
  }
  // Library already checks the requested capabilities with its other reads.
  // Direct list requests must pass the same policy before entering this projection.
  async function taskRows(client: Prisma.TransactionClient, owner: string, focus: TaskQuery) {
    const recent = await client.agentSession.findMany({
      where: sessionsWhere(owner, focus),
      select: { ...targetFields, runs: {
        where: { ...MAIN_RUN_FILTER, userId: owner, ...(focus.running && { status: { in: ['running', 'queued', 'awaiting_approval'] } }) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
        select: { id: true, status: true, novelId: true, taskRootId: true },
      } },
      orderBy: [{ lastRunAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }, { id: 'asc' }],
      skip: ((focus.page ?? 1) - 1) * pageSize(focus), take: pageSize(focus),
    })
    const { pendingSetupRuns, waitingForAuthor } = await import('./resume-points.js')
    const offered = await pendingSetupRuns(client, recent.flatMap(s => s.runs.filter(r => r.status === 'completed' && r.taskRootId).map(r => r.id)))
    const status = { queued: '已排队', running: '还在处理', completed: '已完成', failed: '这次没做完', paused: '已暂停',
      awaiting_approval: '等你确认', cancelled: '已取消' }
    return Promise.all(recent.map(async session => {
      const run = session.runs[0]
      const target = project(session)
      if (!run || run.novelId !== session.novelId) return { target, status: '还没开始' }
      if (run.taskRootId && (offered.has(run.id) || ['running', 'awaiting_approval'].includes(run.status))) {
        const waiting = await waitingForAuthor(client, owner, { ...run, sessionId: session.id }, offered)
        if (waiting) return { target, status: waiting.kind === 'question' ? '等你回复' : '等你确认' }
      }
      return { target, status: status[run.status], completedRun: run.status === 'completed' ? run.id : undefined }
    }))
  }
  async function inspect(owner: string, delivery: Delivery): Promise<StudioState> {
    if (delivery.resume) return (await import('./resume.js')).inspectResume(reader(db), owner, delivery)
    const { sessionId, novelId } = delivery.target
    const client = reader(db)
    const row = await receipt(owner, delivery)
    if (!await target(owner, novelId, sessionId)) {
      // A disconnected submit may still be in flight. Never label an archived
      // window or a lost permission as an unconfirmed creation.
      if (!delivery.newSession || row) return 'attention'
      const existing = await client.agentSession.findFirst({ where: { id: sessionId, novelId, userId: owner }, select: { id: true } })
      return existing || !await client.novel.findFirst({ where: { ...owned(owner), id: novelId }, select: { id: true } })
        ? 'attention' : 'pending'
    }
    if (!row) return 'pending'
    if (row.sessionId !== sessionId || !ownsDraft(row.payload, delivery)) return 'changed'
    if (delivery.targetRunId) {
      if (row.runId || !['in_run', 'in_run_consumed', 'in_run_cancelled'].includes(row.status) ||
        row.revision !== (row.status === 'in_run' ? 0 : 1) || !await supplementMessage(owner, delivery)) return 'changed'
      if (row.status === 'in_run_cancelled') return 'withdrawn'
    } else if (row.status === 'held' && !row.runId && row.revision <= 1) {
      // A dispatch failure advances the revision but retains the exact draft.
      return 'held'
    } else if (row.revision !== (row.runId ? 1 : 0) && row.status !== 'cancelled') return 'changed'
    const runId = delivery.targetRunId ?? row.runId
    if (!runId) return row.status === 'cancelled' ? 'withdrawn' : row.status === 'pending' ? 'queued' : 'attention'
    const run = await client.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, userId: owner, sessionId, novelId, id: runId },
      select: { status: true, taskRootId: true } })
    if (run?.taskRootId && (run.status === 'running' || run.status === 'awaiting_approval' || run.status === 'completed')) {
      const { waitingForAuthor } = await import('./resume-points.js')
      const waiting = await waitingForAuthor(client, owner, { ...run, id: runId, sessionId })
      if (waiting) return waiting
    }
    if (run?.status === 'awaiting_approval') return 'approval'
    if (run?.status === 'completed') return delivery.targetRunId && row.status !== 'in_run_consumed' ? 'attention' : 'done'
    if (run?.status === 'paused' || run?.status === 'failed') return run.status
    return run && ['queued', 'running'].includes(run.status) ? 'running' : 'attention'
  }
  return {
    missions: missionBridge(db),
    parallelSource: async (...args) => (await import('./parallel-source.js')).readParallelSource(db, ...args),
    creative: creativeBridge(db),
    contextRefLabels: async (owner, refs) => (await import('../agent/context-refs.js')).contextRefLabels(owner, refs, reader(db)),
    contextRefs: async (owner, text, refs) => (await import('../agent/context-refs.js')).resolveContextRefs(owner, text, refs, reader(db)),
    async access(owner) {
      const { assertStudioAccountAccess } = await import('../account-access.js')
      try {
        await assertStudioAccountAccess(owner, undefined, reader(db))
        return null
      } catch (error) {
        if ((error as { code?: string })?.code === 'AUTH_PHONE_VERIFICATION_REQUIRED') {
          return { text: verificationRequired }
        }
        throw error
      }
    },
    profileAvatar: async (owner, input, at) => (await import('./profile-avatar.js')).profileAvatarAction(reader(db), owner, input, at),
    renamePrivateBook: async (owner, novelId, title, expected) => (await import('./book-rename.js')).renamePrivateBook(reader(db), owner, novelId, title, expected),
    exportChapters: async (owner, novelId, range, sessionId) => (await import('./prose-storage.js')).exportChapters(db, owner, novelId, range, sessionId),
    readProse: async (owner, novelId, orderIndex, sessionId, continuity) => (await import('./prose-storage.js')).readProse(db, owner, novelId, orderIndex, sessionId, continuity),
    saveProse: async (owner, novelId, draft, sessionId) => (await import('./prose-storage.js')).saveProse(db, owner, novelId, draft, sessionId),
    workbenchRead: async (owner, target) => (await import('./workbench-storage.js')).workbenchRead(db, owner, target),
    workbenchReview: async (owner, request) => (await import('./workbench-review.js')).reviewWorkbench(db, owner, request),
    workbenchCommit: async (owner, action) => (await import('./workbench-review.js')).commitWorkbench(db, owner, action),
    workbenchSave: async (owner, target, command) => (await import('./workbench-storage.js')).workbenchSave(db, owner, target, command),
    readSettings: async (owner, novelId, sessionId, background) => (await import('./setting-storage.js')).readSettings(db, owner, novelId, sessionId, background),
    saveSetting: async (owner, novelId, draft, sessionId) => (await import('./setting-storage.js')).saveSetting(db, owner, novelId, draft, sessionId),
    readPlans: async (owner, novelId, sessionId, background) => (await import('./plan-storage.js')).readPlans(db, owner, novelId, sessionId, background),
    savePlan: async (owner, novelId, draft, sessionId) => (await import('./plan-storage.js')).savePlan(db, owner, novelId, draft, sessionId),
    createBlankBook: async (owner, title, approved, genre) => (await import('./blank-book.js')).createBlankBook(reader(db), owner, title, approved, genre),
    communitySend: async (owner, request, context) => (await import('./community-send.js')).runCommunitySend(reader(db), owner, request, context),
    catalog: async (owner, scope) => (await import('./studio-catalog.js')).writingCatalog(reader(db), owner, scope),
    communityReadable: async (owner, refs) => (await import('./community-access.js')).readableCommunity(reader(db), owner, refs),
    async bindAttachments(owner, items) {
      const { bindWritingAttachments } = await import('./writing-attachments.js')
      try { return await bindWritingAttachments(reader(db), owner, items) }
      catch (error) {
        const { DataAccessError } = await import('../prisma.js')
        if (error instanceof DataAccessError && error.status >= 400 && error.status < 500) return null
        throw error
      }
    },
    communityRead: async (owner, request, at) => (await import('./community-read.js')).runCommunityRead(reader(db), owner, request, at),
    memoryAccess: async owner => (await import('./global-memory.js')).memoryAccess(reader(db), owner),
    globalMemory: async (owner, request, at) => (await import('./global-memory.js')).globalMemoryAction(reader(db), owner, request, at),
    authorModel: async (owner, request, context) => (await import('./author-model.js')).runAuthorModel(reader(db), owner, request, context),
    overview: async (owner, request, at) => (await import('./studio-overview.js')).studioOverview(reader(db), owner, request, at),
    craft: async (owner, request, context) => (await import('./craft.js')).runCraft(reader(db), owner, request, context),
    prepareStudy: async (owner, offerId, now) => (await import('./craft.js')).prepareStudy(db, owner, offerId, now),
    accountAllowed: (owner, tools, approvedShelf) => accountToolsAllowed(reader(db), owner, tools, approvedShelf),
    account: (owner, intent, now) => accountResult(reader(db), owner, intent, now),
    async plan(owner) {
      const { activePlan } = await import('../membership-wallet.js')
      const account = await reader(db).creditAccount.findUnique({ where: { userId: owner } })
      return account?.suspendedAt ? null : activePlan(account, new Date())
    },
    readable: (owner, batch) => resolveReadable(reader(db), owner, batch),
    assertBackgroundAllowed: owner => assertGovernanceAllowed(owner, 'agent', reader(db)),
    async progress(owner, novelId) {
      const client = reader(db)
      if (!await accountToolsAllowed(client, owner, ['chapter_read'])) return null
      const stats = await client.chapter.aggregate({
        where: { authorId: owner, novelId, archivedAt: null, wordCount: { gt: 0 },
          volume: { novelId, archivedAt: null }, novel: owned(owner) },
        _count: true, _sum: { wordCount: true },
      })
      return { chapters: stats._count, words: stats._sum.wordCount ?? 0 }
    },
    async hasBook(owner, novelId) {
      return !!await reader(db).novel.findFirst({ where: { authorId: owner, id: novelId, status: { not: 'archived' } }, select: { id: true } })
    },
    async booksNamed(owner, title) {
      const rows = await reader(db).novel.findMany({
        where: { authorId: owner, title, status: { not: 'archived' } }, select: { id: true }, take: 2,
      })
      return rows.map(book => book.id)
    },
    async booksWithTitles(owner, titles) {
      if (!titles.length || titles.length > pageSize({})) return []
      // Keep duplicates: one extra row disproves uniqueness, even if the
      // first N rows happen to match the entire displayed list.
      return reader(db).novel.findMany({
        where: { ...owned(owner), title: { in: titles } },
        select: { id: true, title: true }, take: titles.length + 1,
      })
    },
    async newTarget(owner, novelId, prompt) {
      const book = await reader(db).novel.findFirst({ where: { ...owned(owner), id: novelId }, select: { title: true } })
      if (!book) return null
      const { fallbackSessionTitle } = await import('../agent/session-title.js')
      return { novelId, novelTitle: book.title, title: newSessionTitle(fallbackSessionTitle(prompt)), sessionId: randomUUID() }
    },
    taskState: (owner, novelId, sessionId, runId) => readTaskState(reader(db), owner, novelId, sessionId, runId),
    liveRun: (owner, target) => supplementTarget(reader(db), owner, target),
    async resumeCandidate(owner, task) {
      return (await import('./resume.js')).resumeCandidate(reader(db), owner, task)
    },
    async lookup(owner, title, novelId) {
      const rows = await reader(db).agentSession.findMany({ where: { ...visible(owner), title, novelId }, select: targetFields,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 6 })
      return rows.map(project)
    },
    async chapterCurrent(owner, saved) {
      const client = reader(db)
      if (!await accountToolsAllowed(client, owner, ['chapter_read'])) return false
      const source = await resolveReadable(client, owner, {
        books: new Set(), sessions: new Set(), chapters: new Set([saved.chapterId]),
      })
      const row = source.chapters.get(saved.chapterId)
      return row?.novelId === saved.novelId && row.savedAt === saved.savedAt
    },
    async chapter(owner, saved, range) {
      const client = reader(db)
      if (!await accountToolsAllowed(client, owner, ['chapter_read'])) return null
      const row = await client.chapter.findFirst({
        where: { id: saved.chapterId, authorId: owner, novelId: saved.novelId, archivedAt: null, updatedAt: new Date(saved.savedAt),
          volume: { novelId: saved.novelId, archivedAt: null },
          novel: { authorId: owner, status: { not: 'archived' } } },
        select: { title: true, content: true },
      })
      if (range && (!row || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
        range.start < 0 || range.start >= range.end || range.end > row.content.length || range.end - range.start > 3000)) return null
      return row && { title: row.title, text: range ? row.content.slice(range.start, range.end) : row.content.slice(-1500) }
    },
    excerpt: (owner, novelId, focus) => readChapter(reader(db), owner, novelId, focus),
    library(owner, query) {
      const client = reader(db)
      return readLibrary(client, owner, query, focus => taskRows(client, owner, focus))
    },
    async tasks(owner, focus) {
      const client = reader(db)
      const tools = queryReadTools({ ...focus, tasks: true, page: focus.page ?? 1 })
      if (!await accountToolsAllowed(client, owner, tools)) return []
      return taskRows(client, owner, focus)
    },
    target, inspect,
    async result(owner, delivery) {
      if (delivery.resume) return (await import('./resume.js')).resumeResult(reader(db), owner, delivery)
      const { finalCopy, readResult } = await import('./results.js')
      if (!delivery.targetRunId) return readResult(db, owner, delivery)
      const { sessionId, novelId } = delivery.target
      const row = await receipt(owner, delivery)
      if (!row || row.runId || row.sessionId !== sessionId || row.status !== 'in_run_consumed' || row.revision !== 1 ||
        !ownsDraft(row.payload, delivery)) return null
      const accepted = await supplementMessage(owner, delivery)
      if (!accepted) return null
      const last = await reader(db).agentMessage.findFirst({
        where: { sessionId, runId: delivery.targetRunId, role: 'assistant',
          createdAt: { gt: new Date(Math.max(row.updatedAt.getTime(), accepted.createdAt.getTime())) },
          run: { ...MAIN_RUN_FILTER, userId: owner, novelId, status: 'completed', engine: 'loop', session: visible(owner) } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { parts: true },
      })
      const summary = finalCopy(last?.parts)
      return summary ? { summary } : null
    },
    async check(owner, now, requested, scope) {
      const denied: CreditDecision = { reply: { text: '可以在用量设置中查看或使用重置卡。', component: { kind: 'studio-limit', next: ['usage'] } } }
      const allowed = () => accountToolsAllowed(reader(db), owner, ['account_credits'])
      if (requested && !await allowed()) return denied
      const { getCreditSummary } = await import('../credits.js')
      const decision = cardDecision(await getCreditSummary(owner, reader(db)), now, requested, scope)
      if (!requested && decision?.reply.component?.kind === 'studio-limit' && !await allowed()) return denied
      return decision
    },
    async send(owner, delivery, request) {
      if (delivery.resume) return (await import('./resume.js')).admitResume(db, owner, request, delivery)
      const { admitAuthorDraft } = await import('./author-queue.js')
      const status = await admitAuthorDraft(db, owner, request, delivery)
      return status === 'queued' ? inspect(owner, delivery) : status
    },
    async pauseRun(owner, runId) {
      const { stopLoopRun } = await import('../agent/run-service.js')
      return stopLoopRun(owner, runId)
    },
    async withdraw(owner, delivery) {
      if (delivery.resume) return inspect(owner, delivery)
      if (await inspect(owner, delivery) !== 'queued') return inspect(owner, delivery)
      const { actOnQueuedRequest } = await import('../agent/request-queue.js')
      try { await actOnQueuedRequest(owner, delivery.target.sessionId, delivery.queueId, 'delete', 0) }
      catch (error) {
        if ((error as { code?: string })?.code !== 'QUEUE_CHANGED') throw error
        return 'attention'
      }
      return inspect(owner, delivery)
    },
    async used(owner, request, offer) {
      const card = await reader(db).creditResetCard.findUnique({
        where: { userId_useKey: { userId: owner, useKey: 'agent:' + request } },
        select: { id: true, usedAt: true },
      })
      return card?.id === offer.cardId && !!card.usedAt
    },
    async redeem(owner, request, offer) {
      const { creditTransaction } = await import('../credit-policy.js')
      const { lockAccountOrders } = await import('../membership-order-lock.js')
      const { redeemCreditResetCardInTransaction } = await import('../credit-reset-cards.js')
      const { getCreditSummary } = await import('../credits.js')
      return creditTransaction(async tx => {
        await lockAccountOrders(tx, owner)
        const saved = await tx.creditResetCard.findUnique({ where: { userId_useKey: { userId: owner, useKey: 'agent:' + request } } })
        if (saved) return saved.id === offer.cardId ? 'used' as const : 'changed' as const
        const now = new Date()
        if (offer.deadline <= now.getTime()) return 'changed' as const
        if (!await accountToolsAllowed(tx, owner, ['account_credits'])) return 'changed' as const
        const current = cardDecision(await getCreditSummary(owner, tx), now.getTime(), offer.requested)?.offer
        if (current?.cardId !== offer.cardId || current.cycle !== offer.cycle) return 'changed' as const
        const receipt = await redeemCreditResetCardInTransaction(tx, owner, { source: 'agent', key: request }, now)
        if (receipt.cardId !== offer.cardId) throw Error('Card changed during redemption')
        return 'used' as const
      })
    },
  }
}
