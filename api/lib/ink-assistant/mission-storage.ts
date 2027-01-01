import type { Prisma, PrismaClient, AgentGoal } from '@prisma/client'
import { env } from '../../config/env.js'
import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { activeChapterScope } from '../data/internal.js'
import { reader } from './read-scope.js'
import { visible } from './catalog-access.js'
import { inTransaction, contentAccess } from './content-access.js'
import { runtimeJson } from '../agent/runtime-common.js'
import { changeGoal, lockOwnedGoal } from '../agent/goal-store.js'
import { inspectGoalEvidence } from '../agent/goal-evidence.js'
import { criterion, missionState, saveReview, type Verdict } from './mission-state.js'
import type { MissionAction, MissionPointer, MissionReview } from './mission-tools.js'
import { DataAccessError } from '../prisma.js'

type Tx = Prisma.TransactionClient
export type MissionBridge = ReturnType<typeof missionBridge>
type Pointer = Pick<MissionPointer, 'goalId' | 'sessionId' | 'novelId'>
async function find(tx: Tx, owner: string, target: Pick<InkTarget, 'novelId' | 'sessionId'>, id?: string) {
  const goal = await tx.agentGoal.findFirst({ where: { userId: owner, novelId: target.novelId, sessionId: target.sessionId,
    id, session: visible(owner) }, orderBy: { createdAt: 'desc' } })
  if (!goal || goal.pendingRevision) return
  const state = await missionState(tx, goal)
  return state && { goal, state }
}
async function evidence(tx: Tx, owner: string, goal: AgentGoal) {
  const runId = goal.currentRunId
  if (!runId || goal.status !== 'active' || goal.phase !== 'reviewing' || goal.reasonCode !== 'INK_REVIEW') return
  const run = await tx.agentRun.findFirst({ where: { id: runId, novelId: goal.novelId, userId: owner, sessionId: goal.sessionId,
    status: { in: ['completed', 'failed'] } }, select: { outputSummary: true, status: true } })
  if (!run) return
  const inspection = await inspectGoalEvidence(tx, goal)
  if (inspection.blockers.some(b => ['CHILD_EXECUTING', 'USAGE_UNRESOLVED', 'OPERATION_UNRESOLVED',
    'IMPORT_AWAITING_RESULT', 'GOAL_SCOPE_DECISION_REQUIRED'].includes(b.code))) return
  const { chapters, plans, reports } = inspection.facts
  const { novelId, sessionId } = goal
  try {
    await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools: ['task_context_read',
    ...(chapters.length ? ['chapter_read'] : []), ...(plans.length ? ['plan_read'] : []), ...(reports.length ? ['research_report_read'] : [])] })
  } catch (error) {
    if (error instanceof DataAccessError) return
    throw error
  }
  const drafts = chapters.length ? await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner,
    id: { in: chapters.map(c => c.id) } }, select: { title: true, content: true, orderIndex: true, revision: true },
    orderBy: { orderIndex: 'asc' } }) : []
  const materials = plans.length || reports.length ? await tx.agentArtifact.findMany({ where: { run: { userId: owner, novelId },
    id: { in: [...plans, ...reports].map(p => p.id) } }, select: { title: true, content: true }, orderBy: { id: 'asc' } }) : []
  if (drafts.length !== chapters.length || materials.length !== plans.length + reports.length) return
  const items = [...materials, ...drafts]
  const per = Math.floor(9800 / Math.max(items.length, 1))
  const data = { status: run.status, reply: run.outputSummary?.slice(0, 1200) ?? null, deliverable: inspection.hasDeliverable,
    blockers: inspection.blockers.map(b => b.code), items: items.map(({ content, ...meta }) => ({
      ...meta, length: content.length, ...(content.length <= per ? { content } :
        { excerpt: content.slice(0, Math.ceil(per / 2)) + '…' + content.slice(-Math.ceil(per / 2)) }) })) }
  const binding: MissionReview = { goalId: goal.id, sessionId, novelId, runId, revision: goal.currentRevision,
    goalEpoch: String(goal.epoch), progress: inspection.progressHash, evidence: runtimeJson(data).hash }
  return { binding, data, objective: inspection.objective }
}

export function missionBridge(db: PrismaClient) {
  return {
    enabled: () => env.agentGoalEnabled,
    async selection(owner: string, target: InkTarget) {
      const { getWindowConfiguration } = await import('../agent/window-configuration.js')
      return (await getWindowConfiguration(owner, target.sessionId, reader(db))).configuration.model
    },
    async status(owner: string, target: InkTarget) {
      const found = await find(reader(db), owner, target)
      if (!found) return
      const { goal, state } = found
      return { goalId: goal.id, version: goal.stateVersion, status: goal.status, phase: goal.phase,
        reasonCode: goal.reasonCode, plan: state.stages, summary: state.review?.verdict.summary }
    },
    async start(owner: string, epoch: number, request: string, action: Extract<MissionAction, { operation: 'start' }>) {
      return inTransaction(db, true, async tx => {
        const { target, models, stages, objective, tokenLimit } = action
        const { createAgentGoal } = await import('../agent/goal-service.js')
        if (!models.length && !action.fresh && runtimeJson({ model: await this.selection(owner, target) ?? null }).hash !== runtimeJson({ model: action.windowModel ?? null }).hash) {
          throw new DataAccessError(409, 'GOAL_CONFLICT', '会话模型已经变化。')
        }
        const snapshot = await createAgentGoal(owner, action.fresh ? { novelId: target.novelId } : { sessionId: target.sessionId }, {
          requestId: request, objective, options: { mode: 'build', agentWritingProtocol: 1, agentQuestionProtocol: 2,
            ...(action.windowModel && { ...action.windowModel, modelSelectionExplicit: true as const }),
            ...(models.length && { modelTier: models[0], modelSelectionExplicit: true as const }) },
          ...(tokenLimit && { limits: { tokenLimit } }),
        }, { confirmedInk: tx })
        const session = await tx.agentSession.findFirst({ where: { ...visible(owner), id: snapshot.sessionId, novelId: target.novelId,
          spawnedFromSessionId: null }, select: { title: true, sandboxMode: true, novel: { select: { title: true } } } })
        if (!session || session.novel.title !== target.novelTitle || !action.fresh && session.title !== target.title ||
            session.sandboxMode === 'read_only' || snapshot.novelId !== target.novelId) {
          throw new DataAccessError(409, 'GOAL_CONFLICT', '托管目标已变化或为只读。')
        }
        const startHash = runtimeJson({ epoch, action }).hash
        const prior = await missionState(tx, { id: snapshot.id, currentRevision: snapshot.revision })
        if (prior) {
          if (prior.startHash !== startHash) throw new DataAccessError(409, 'GOAL_CONFLICT', '托管确认内容已变化。')
          return snapshot
        }
        const original = await tx.agentGoalRevision.findUniqueOrThrow({ where: {
          goalId_revision: { goalId: snapshot.id, revision: snapshot.revision } } })
        if ((original.request as { inkSupervision?: number } | null)?.inkSupervision !== 1) {
          throw new DataAccessError(409, 'GOAL_CONFLICT', '原任务未确认托管。')
        }
        await tx.agentGoalEvidence.create({ data: { goalId: snapshot.id, revision: snapshot.revision,
          criterionId: criterion, kind: criterion, status: 'verified', verifiedAt: new Date(), description: '作者确认的小墨创作托管',
          receipt: runtimeJson({ startHash, stages, models, epoch, modelIndex: 0, handoff: !!action.handoff }).value } })
        return snapshot
      })
    },
    async receipt(owner: string, request: string, key: Pointer & { operation: 'pause' | 'resume' | 'cancel' }) {
      const command = await reader(db).agentGoalCommand.findUnique({ where: { userId_requestId: { userId: owner, requestId: request } } })
      const row = command?.response as { id?: string; novelId?: string; sessionId?: string; status?: string; reasonCode?: string } | null
      return row?.id === key.goalId && row.novelId === key.novelId && row.sessionId === key.sessionId &&
        row.reasonCode !== 'INK_TRANSFERRED' && row.status === ({ pause: 'paused', resume: 'active', cancel: 'cancelled' })[key.operation]
    },
    async control(owner: string, requestId: string, action: Exclude<MissionAction, { operation: 'start' }>) {
      const { actOnAgentGoal } = await import('../agent/goal-service.js')
      const found = await find(db, owner, action.target, action.goalId)
      if (!found || action.owner !== owner || found.goal.stateVersion !== action.version) return
      const result = await actOnAgentGoal(owner, action.target.sessionId, action.goalId, { requestId, expectedStateVersion: action.version,
        action: action.operation, ...(action.operation === 'resume' && action.model && {
          model: { modelTier: action.model, modelSelectionExplicit: true as const } }) },
      action.answer ? { confirmedInkAnswer: action.answer } : undefined)
      if (result.reasonCode === 'INK_TRANSFERRED' ||
          result.status !== ({ pause: 'paused', resume: 'active', cancel: 'cancelled' })[action.operation]) return
      return result
    },
    async poll(owner: string, ref: MissionPointer) {
      const tx = reader(db)
      const found = await find(tx, owner, ref, ref.goalId)
      if (!found || found.state.epoch !== ref.epoch) return
      const { goal, state } = found
      const review = await evidence(tx, owner, goal)
      if (!review && goal.status === 'active' && goal.reasonCode === 'INK_REVIEW' && goal.phase === 'reviewing') {
        await this.block(owner, ref)
        return { status: 'blocked', phase: 'idle', reason: 'INK_REVIEW_UNAVAILABLE', review: undefined, last: undefined }
      }
      let last: string | undefined
      if (goal.reasonCode === 'INK_NEEDS_AUTHOR') {
        try {
          await contentAccess(tx, owner, goal.novelId, goal.sessionId, { mode: 'build',
            tools: ['task_context_read', 'chapter_read', 'plan_read', 'research_report_read'] })
          last = state.review?.verdict.summary
        } catch (error) {
          if (!(error instanceof DataAccessError)) throw error
        }
      }
      return { status: goal.status, phase: goal.phase, reason: goal.reasonCode, last,
        ...(review && { review: { ...review, plan: state.stages, prior: state.review?.verdict ?? state.handoffReview,
          answer: state.answer, unchanged: state.review && state.review.progress === review.binding.progress } }) }
    },
    async current(owner: string, key: MissionReview) {
      const tx = reader(db)
      const found = await find(tx, owner, key, key.goalId)
      if (!found || String(found.goal.epoch) !== key.goalEpoch || found.goal.currentRevision !== key.revision ||
          found.goal.currentRunId !== key.runId) return false
      const check = await evidence(tx, owner, found.goal)
      return check?.binding.progress === key.progress && check.binding.evidence === key.evidence
    },
    async finish(owner: string, key: MissionReview, verdict?: Verdict, accountEpoch?: number) {
      return inTransaction(db, true, async tx => {
        const g = await lockOwnedGoal(tx, owner, key.sessionId, key.goalId)
        if (g.novelId !== key.novelId || String(g.epoch) !== key.goalEpoch || g.currentRevision !== key.revision ||
            g.currentRunId !== key.runId || g.phase !== 'reviewing' || g.status !== 'active' || g.reasonCode !== 'INK_REVIEW') return
        const state = await missionState(tx, g)
        if (!state) return
        const checked = verdict && await evidence(tx, owner, g)
        if (!checked || checked.binding.progress !== key.progress || checked.binding.evidence !== key.evidence || !verdict) {
          await changeGoal(tx, g, { status: 'blocked', phase: 'idle', reasonCode: 'INK_REVIEW_UNVERIFIED', nextEligibleAt: null })
          return
        }
        if (state.handoff && checked.data.status === 'failed' && !checked.data.deliverable &&
            !checked.data.items.length && env.agentGoalEnabled) {
          const { transferMission } = await import('./mission-handoff.js')
          await tx.$executeRaw`SAVEPOINT ink_goal_transfer`
          try {
            const result = await transferMission(tx, g, { ...state, epoch: accountEpoch ?? state.epoch }, checked.objective, verdict, checked.data.blockers)
            if (result) return result
          } catch (error) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT ink_goal_transfer`
            if (!(error instanceof DataAccessError)) throw error
            await changeGoal(tx, g, { status: 'blocked', phase: 'idle', reasonCode: 'INK_TRANSFER_UNAVAILABLE', nextEligibleAt: null })
            return
          } finally {
            await tx.$executeRaw`RELEASE SAVEPOINT ink_goal_transfer`
          }
        }
        await saveReview(tx, g, state, key.runId, key.progress, verdict, checked.data.status === 'failed')
      })
    },
    async block(owner: string, ref: Pointer) {
      return inTransaction(db, true, async tx => {
        const g = await lockOwnedGoal(tx, owner, ref.sessionId, ref.goalId)
        if (g.novelId === ref.novelId && g.phase === 'reviewing' && g.status === 'active' && g.reasonCode === 'INK_REVIEW' &&
            await missionState(tx, g)) await changeGoal(tx, g, { status: 'blocked', phase: 'idle', reasonCode: 'INK_REVIEW_UNAVAILABLE', nextEligibleAt: null })
      })
    },
  }
}
