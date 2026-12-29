import { createHash, randomUUID } from 'node:crypto'
import type { AgentSchedule, Prisma } from '@prisma/client'
import type { AgentMessagePart, AgentStreamEvent, StartAgentLoopRunRequest, StartAgentLoopRunResponse } from '../../../shared/contracts/index.js'
import { getAgentToolPresentation } from '../../../shared/agent-tool-presentation.js'
import { creditResetCardCommandTool, creditResetCardDate, creditResetCardInventoryText, readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'
import { plans } from '../../../shared/membership.js'
import { getCreditResetCardInventory, redeemCreditResetCardInTransaction } from '../credit-reset-cards.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { lockAccountOrders } from '../membership-order-lock.js'
import { DataAccessError } from '../prisma.js'
import { withHumanAdmission } from './goal-activation-authority.js'
import { runtimeJson, runtimeTransaction } from './runtime-common.js'
import { readClaimedSchedule, scheduleTriggerKey, type ScheduleInvocation } from './runtime-schedule-source.js'

const noModelUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
const explainedUseFailures = new Set([
  'RESET_CARD_MEMBERSHIP_REQUIRED', 'RESET_CARD_AGENT_DISABLED', 'RESET_CARD_AGENT_THRESHOLD',
  'RESET_CARD_UNAVAILABLE', 'RESET_CARD_ALLOWANCE_UNAVAILABLE',
])

function advanceSchedule(tx: Prisma.TransactionClient, schedule: AgentSchedule, runId: string) {
  return tx.agentSchedule.update({ where: { id: schedule.id }, data: { lastRunId: runId, lockedAt: null,
    nextRunAt: new Date(schedule.nextRunAt.getTime() + schedule.cadenceMinutes * 60_000) } })
}

/** Invoked only by the owner HTTP start route or the scheduler's verified due claim. */
export async function tryRunCreditResetCardCommand(userId: string, input: StartAgentLoopRunRequest,
  origin: 'author' | ScheduleInvocation): Promise<StartAgentLoopRunResponse | null> {
  if (input.contextRefs?.length || input.selection || input.attachments?.length || input.publicWebQuestion || input.pinnedSubagentId) return null
  const scheduled = origin !== 'author'
  const command = readCreditResetCardCommand(input.prompt, scheduled)
  if (!command) return null
  if (!scheduled && command === 'use' && !input.clientRequestId) {
    throw new DataAccessError(400, 'RESET_CARD_REQUEST_ID_REQUIRED', '请从创作窗口重新发送使用重置卡的请求。')
  }
  const sourceKey = scheduled ? scheduleTriggerKey(origin.id, origin.scheduledAt) : input.clientRequestId ?? randomUUID()
  const runId = createHash('sha256').update(JSON.stringify(['credit-reset-card', userId, sourceKey])).digest('hex')
  const response = { runId, sessionId: input.sessionId, runGoalId: null, status: 'completed' as const, streamUrl: '/api/agent/runs/' + runId + '/stream' }
  return runtimeTransaction(async tx => {
    if (command === 'use') await lockAccountOrders(tx, userId)
    const now = new Date()
    await assertGovernanceAllowed(userId, 'agent', tx)
    const session = await tx.agentSession.findFirst({ where: { id: input.sessionId, userId, novelId: input.novelId,
      novel: { authorId: userId } }, select: { id: true, spawnedFromRunId: true } })
    if (!session) throw new DataAccessError(404, 'NOT_FOUND', '会话不存在或无权访问。')
    if (session.spawnedFromRunId) return null
    const baseline = await tx.agentRun.findUnique({ where: { id: runId }, select: { sessionId: true, inputSummary: true } })
    const claimed = scheduled && (!baseline || await tx.agentSchedule.count({ where: { id: origin.id,
      nextRunAt: origin.scheduledAt, lockedAt: origin.lockedAt } }))
    const schedule = claimed && scheduled ? await readClaimedSchedule(tx, origin, {
      userId, sessionId: input.sessionId, novelId: input.novelId, prompt: input.prompt,
    }) : null
    if (baseline) {
      if (baseline.sessionId !== input.sessionId || baseline.inputSummary !== input.prompt) {
        throw new DataAccessError(409, 'RESET_CARD_REQUEST_CONFLICT', '同一发送请求中的重置卡命令已变化。')
      }
      if (schedule) await advanceSchedule(tx, schedule, runId)
      return response
    }
    let text: string
    let failureCode: string | undefined
    if (command === 'query') text = creditResetCardInventoryText(await getCreditResetCardInventory(userId, tx, now))
    else if (command === 'history') {
      const history = await tx.creditResetCard.findMany({ where: { userId, usedAt: { not: null } },
        orderBy: [{ usedAt: 'desc' }, { id: 'desc' }], take: 20, select: { usedAt: true, usedPlan: true } })
      text = history.length ? '最近的重置卡使用记录：\n' + history.map(card =>
        '- ' + creditResetCardDate(card.usedAt!) + '，重置了' + plans[card.usedPlan!].name + '的套餐额度。').join('\n')
        : '当前没有重置卡使用记录。'
    } else {
      try {
        const result = await redeemCreditResetCardInTransaction(tx, userId, { source: 'agent', key: runId }, new Date())
        const resetsAt = creditResetCardDate(result.resetsAt)
        text = '已使用一张重置卡。' + plans[result.plan].name + ' 的套餐额度已恢复，周期从现在重新计算，下次重置时间为 ' + resetsAt + '。'
      } catch (error) {
        if (!(error instanceof DataAccessError) || !explainedUseFailures.has(error.code)) throw error
        failureCode = error.code
        text = error.message
      }
    }
    const finish = new Date()
    const messageId = randomUUID(), callId = randomUUID()
    const toolName = creditResetCardCommandTool[command]
    const title = getAgentToolPresentation(toolName).label
    const durationMs = finish.getTime() - now.getTime()
    const summary = failureCode ? text : command === 'use' ? '已使用一张重置卡' : '已读取'
    const toolPart = { type: 'tool-call', callId, toolName, title, args: {},
      status: failureCode ? 'failed' : 'success', summary, durationMs } satisfies AgentMessagePart
    await tx.agentRun.create({ data: { id: runId, userId, sessionId: input.sessionId, novelId: input.novelId,
      mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', status: 'completed',
      startedAt: now, finishedAt: finish, inputSummary: input.prompt, outputSummary: text, usage: noModelUsage,
      startRequest: runtimeJson(scheduled ? input : withHumanAdmission(input)).value,
    } })
    await tx.agentMessage.createMany({ data: [
      { runId, sessionId: input.sessionId, role: 'user', parts: [{ type: 'text', text: input.prompt }], createdAt: now },
      { id: messageId, runId, sessionId: input.sessionId, role: 'assistant', parts: [toolPart, { type: 'text', text, afterTools: true }], createdAt: finish },
    ] })
    const base = { runId, ts: finish.toISOString() }
    const events: AgentStreamEvent[] = [
      { ...base, ts: now.toISOString(), seq: 1, type: 'message.start', role: 'assistant', messageId },
      { ...base, ts: now.toISOString(), seq: 2, type: 'tool.call', messageId, callId, toolName, title, args: {} },
      { ...base, seq: 3, type: 'tool.result', messageId, callId, toolName, ok: !failureCode, summary, durationMs,
        ...(failureCode ? { failureCode } : {}) },
      { ...base, seq: 4, type: 'text.final', messageId, text, asReasoning: false, afterTools: true },
      { ...base, seq: 5, type: 'run.finished', status: 'succeeded', usage: noModelUsage, artifacts: [], outputSummary: text },
    ]
    await tx.agentRunEvent.createMany({ data: events.map(event => ({ runId, seq: event.seq, type: event.type, payload: runtimeJson(event).value })) })
    await tx.agentSession.update({ where: { id: input.sessionId }, data: { lastRunAt: finish } })
    if (schedule) await advanceSchedule(tx, schedule, runId)
    return response
  })
}
