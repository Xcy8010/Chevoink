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
export type Status = 'queued' | 'running' | 'done' | 'withdrawn' | 'attention' | 'approval' | 'pending' | 'changed' | 'question'
export type StudioState = Status | { kind: 'approval' | 'question'; key: string }

// The durable executor can wait for a decision while keeping a running
// lease. Read only its open request, never the tool payload or a command
// that could accept, reject or expire an approval on the author's behalf.
async function outstanding(db: Prisma.TransactionClient, runId: string, root: string) {
  const [row] = await db.$queryRaw<{ id: string; type: string; deadline: string | null; at: Date }[]>`
    SELECT r.id, r.type, r.payload->>'expiresAt' AS deadline, now() AS at
    FROM agent_execution_outbox r
    WHERE r.run_id = ${runId} AND r.task_root_id = ${root}
      AND r.type IN ('approval.requested', 'question.requested')
      AND NOT EXISTS (
        SELECT 1 FROM agent_execution_outbox d
        WHERE d.event_key = (CASE WHEN r.type = 'question.requested' THEN 'question-answer:' ELSE 'approval-decision:' END) || r.id
      )
    ORDER BY r.sequence DESC LIMIT 1
  `
  if (row?.deadline && Date.parse(row.deadline) > row.at.getTime()) {
    return { kind: row.type === 'question.requested' ? 'question' as const : 'approval' as const, key: row.id }
  }
}

export function ownsDraft(payload: Prisma.JsonValue, delivery: Delivery) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  const stamp = payload.inkOrigin
  return !!stamp && typeof stamp === 'object' && !Array.isArray(stamp) && stamp.version === 1 && stamp.name === delivery.sender
    && payload.clientRequestId === delivery.queueId && payload.novelId === delivery.target.novelId
    && payload.sessionId === delivery.target.sessionId && payload.prompt === delivery.prompt && payload.publicWebQuestion === delivery.query
}

export type CreditDecision = { reply: InkReply; offer?: CardOffer }
export interface StudioBridge {
  access(owner: string): Promise<InkReply | null>
  plan(owner: string): Promise<Plan | null>
  readable(owner: string, batch: ReadSet): Promise<Readable>
  hasBook(owner: string, novelId: string): Promise<boolean>
  lookup(owner: string, title?: string, novelId?: string): Promise<InkTarget[]>
  target(owner: string, novelId: string, sessionId: string): Promise<InkTarget | null>
  check(owner: string, now: number): Promise<CreditDecision | null>
  send(owner: string, delivery: Delivery, request: string): Promise<StudioState>
  inspect(owner: string, delivery: Delivery): Promise<StudioState>
  result(owner: string, delivery: Delivery): Promise<InkResult | null>
  withdraw(owner: string, delivery: Delivery): Promise<StudioState>
  redeem(owner: string, request: string, offer: CardOffer): Promise<'used' | 'changed'>
  used(owner: string, request: string, offer: CardOffer): Promise<boolean>
  chapter(owner: string, saved: { novelId: string; chapterId: string; savedAt: number }): Promise<{ title: string; text: string } | null>
  excerpt(owner: string, novelId: string | undefined, focus: Reading): Promise<Passage | { problem: string } | undefined>
  tasks(owner: string, focus: TaskQuery): Promise<TaskBrief[]>
}

export function cardDecision(summary: CreditAccountSummary, now: number): CreditDecision | null {
  if (summary.suspended || summary.globallyPaused && !summary.tester?.pauseExempt) {
    return { reply: { text: '创作区现在不能接新任务。我先把这句话留在这儿。' } }
  }
  const membership = summary.formalMembership
  if (membership?.spendable ?? ((summary.totalRemaining ?? 0) > 0)) return null
  if (membership && !membership.walletExhausted || !membership && (summary.reserved ?? 0) > 0) {
    return { reply: { text: '另一项任务还占着创作额度，等它结算后再看。暂时不用重置卡。' } }
  }
  const inventory = summary.resetCards
  const reset = membership ? membership.resetsAt : summary.resetsAt
  const resetsAt = reset && Date.parse(reset) > now && (!membership?.subscriptionEndsAt || Date.parse(reset) <= Date.parse(membership.subscriptionEndsAt))
    ? reset : undefined
  const card = inventory?.availableCards.find(item => item.id === inventory.nextCardId && Date.parse(item.expiresAt) > now)
  const allowed = card && membership && inventory?.agentEnabled && membership.remainingPercent < 10 && membership.periodStartedAt && resetsAt
  const offer = allowed ? {
    cardId: card.id, cycle: membership.periodStartedAt!, deadline: Math.min(now + 5 * 60_000, Date.parse(card.expiresAt), Date.parse(resetsAt)),
  } : undefined
  const next: Extract<NonNullable<InkReply['component']>, { kind: 'studio-limit' }>['next'] =
    offer ? ['confirm-card'] : card ? ['usage'] : summary.plan === 'ultra' ? ['packs'] : ['packs', 'upgrade']
  if (resetsAt) next.push('wait')
  const text = offer ? '创作额度用完了。你还有重置卡，要现在用一张吗？新周期会从用卡时开始。'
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
  return { queueId, target, sender, prompt, mode: action.kind, ...(action.kind === 'search' ? { query: action.query } : {}) }
}

export function queuePayload(delivery: Delivery): StartAgentLoopRunRequest {
  return {
    clientRequestId: delivery.queueId, novelId: delivery.target.novelId, sessionId: delivery.target.sessionId,
    mode: 'build', prompt: delivery.prompt,
    ...(delivery.mode === 'search' && delivery.query ? { publicWebQuestion: delivery.query } : {}),
  }
}

const targetFields = { id: true, title: true, novelId: true, novel: { select: { title: true } } } as const
type Row = { id: string; title: string; novelId: string; novel: { title: string } }
const visible = (userId: string) => ({
  userId, status: 'active' as const, spawnedFromRunId: null, novel: { authorId: userId, status: { not: 'archived' as const } },
})
const project = (s: Row): InkTarget => ({ sessionId: s.id, novelId: s.novelId, novelTitle: s.novel.title, title: s.title })

export async function resolveReadable(db: Prisma.TransactionClient, owner: string, batch: ReadSet): Promise<Readable> {
  const own = { authorId: owner, status: { not: 'archived' as const } }
  const [books, sessions, chapters] = await Promise.all([
    batch.books.size ? db.novel.findMany({ where: { ...own, id: { in: [...batch.books] } }, select: { id: true } }) : [],
    batch.sessions.size ? db.agentSession.findMany({ where: { ...visible(owner), id: { in: [...batch.sessions] } },
      select: { id: true, novelId: true } }) : [],
    batch.chapters.size ? db.chapter.findMany({
      where: { authorId: owner, archivedAt: null, novel: own, id: { in: [...batch.chapters] } },
      select: { id: true, novelId: true, updatedAt: true },
    }) : [],
  ])
  return {
    books: new Set(books.map(book => book.id)),
    sessions: new Map(sessions.map(t => [t.id, t.novelId])),
    chapters: new Map(chapters.map(c => [c.id, { novelId: c.novelId, savedAt: c.updatedAt.getTime() }])),
  }
}

export function studioBridge(db: PrismaClient): StudioBridge {
  async function target(owner: string, novelId: string, sessionId: string) {
    const row = await reader(db).agentSession.findFirst({ where: { ...visible(owner), id: sessionId, novelId }, select: targetFields })
    return row && project(row)
  }
  async function inspect(owner: string, delivery: Delivery): Promise<StudioState> {
    const { sessionId, novelId } = delivery.target
    if (!await target(owner, novelId, sessionId)) return 'attention'
    const row = await reader(db).agentQueuedRequest.findFirst({ where: { userId: owner, id: delivery.queueId },
      select: { status: true, sessionId: true, revision: true, runId: true, payload: true } })
    if (!row) return 'pending'
    if (row.sessionId !== sessionId || !ownsDraft(row.payload, delivery)
      || row.revision !== (row.runId ? 1 : 0) && row.status !== 'cancelled') return 'changed'
    if (row.runId) {
      const client = reader(db)
      const run = await client.agentRun.findFirst({ where: { userId: owner, sessionId, novelId, id: row.runId },
        select: { status: true, taskRootId: true } })
      if (run?.taskRootId && (run.status === 'running' || run.status === 'awaiting_approval')) {
        const waiting = await outstanding(client, row.runId, run.taskRootId)
        if (waiting) return waiting
      }
      if (run?.status === 'awaiting_approval') return 'approval'
      if (run?.status === 'completed') return 'done'
      return run && ['queued', 'running'].includes(run.status) ? 'running' : 'attention'
    }
    return row.status === 'cancelled' ? 'withdrawn' : row.status === 'pending' ? 'queued' : 'attention'
  }
  return {
    async access(owner) {
      const { assertStudioAccountAccess } = await import('../account-access.js')
      try {
        await assertStudioAccountAccess(owner, undefined, reader(db))
        return null
      } catch (error) {
        if ((error as { code?: string })?.code === 'AUTH_PHONE_VERIFICATION_REQUIRED') {
          return { text: '要使用创作区的功能，得先在账号设置里验证手机号。我们还可以在这里聊。' }
        }
        throw error
      }
    },
    async plan(owner) {
      const { activePlan } = await import('../membership-wallet.js')
      const account = await reader(db).creditAccount.findUnique({ where: { userId: owner } })
      return account?.suspendedAt ? null : activePlan(account, new Date())
    },
    readable: (owner, batch) => resolveReadable(reader(db), owner, batch),
    async hasBook(owner, novelId) {
      return !!await reader(db).novel.findFirst({ where: { authorId: owner, id: novelId, status: { not: 'archived' } }, select: { id: true } })
    },
    async lookup(owner, title, novelId) {
      const rows = await reader(db).agentSession.findMany({ where: { ...visible(owner), title, novelId }, select: targetFields,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 6 })
      return rows.map(project)
    },
    async chapter(owner, saved) {
      const row = await reader(db).chapter.findFirst({
        where: { id: saved.chapterId, authorId: owner, novelId: saved.novelId, archivedAt: null, updatedAt: new Date(saved.savedAt),
          novel: { authorId: owner, status: { not: 'archived' } } },
        select: { title: true, content: true },
      })
      return row && { title: row.title, text: row.content.slice(-1500) }
    },
    excerpt: (owner, novelId, focus) => readChapter(reader(db), owner, novelId, focus),
    async tasks(owner, focus) {
      const client = reader(db)
      const recent = await client.agentSession.findMany({
        where: { ...visible(owner), id: focus.session, title: focus.title, novelId: focus.novelId },
        select: { ...targetFields, runs: {
          where: { ...MAIN_RUN_FILTER, userId: owner }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
          select: { id: true, status: true, novelId: true, taskRootId: true },
        } },
        orderBy: [{ lastRunAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }, { id: 'asc' }], take: 3,
      })
      const status = { queued: '已排队', running: '还在处理', completed: '已完成', failed: '这次没做完', paused: '已暂停',
        awaiting_approval: '等你确认', cancelled: '已取消' }
      return Promise.all(recent.map(async session => {
        const run = session.runs[0]
        const target = project(session)
        if (!run || run.novelId !== session.novelId) return { target, status: '还没开始' }
        if (run.taskRootId && ['running', 'awaiting_approval'].includes(run.status)) {
          const waiting = await outstanding(client, run.id, run.taskRootId)
          if (waiting) return { target, status: waiting.kind === 'question' ? '等你回复' : '等你确认' }
        }
        return { target, status: status[run.status] }
      }))
    },
    target, inspect,
    async result(owner, delivery) {
      const { readResult } = await import('./results.js')
      return readResult(db, owner, delivery)
    },
    async check(owner, now) {
      const { getCreditSummary } = await import('../credits.js')
      return cardDecision(await getCreditSummary(owner, reader(db)), now)
    },
    async send(owner, delivery, request) {
      const { admitAuthorDraft } = await import('./author-queue.js')
      const status = await admitAuthorDraft(db, owner, request, delivery)
      return status === 'queued' ? inspect(owner, delivery) : status
    },
    async withdraw(owner, delivery) {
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
        const current = cardDecision(await getCreditSummary(owner, tx), now.getTime())?.offer
        if (current?.cardId !== offer.cardId || current.cycle !== offer.cycle) return 'changed' as const
        const receipt = await redeemCreditResetCardInTransaction(tx, owner, { source: 'agent', key: request }, now)
        if (receipt.cardId !== offer.cardId) throw Error('Card changed during redemption')
        return 'used' as const
      })
    },
  }
}
