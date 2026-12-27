import { selectWeightedModelRuntime } from '../model-weighted-routing.js'
import { untilCompletionControl } from './execution-control.js'
import { observeLegacyContentProgress, observeRequiredResult, observeSemanticTransition, observeSemanticReadProgress, nextStagnantBatch } from './semantic-progress.js'
import type { AgentExecutionMode, AgentMessagePart, AgentStreamEventBody, AgentTokenUsage } from '../../../shared/contracts/index.js'
import { containsAgentProtocolInvocation, stripAgentProtocolArtifacts } from '../../../shared/agent-output.js'
import { chatWithTools, type ChatMessage } from '../ai-service.js'
import { AGENT_CONTENT_POLICY, formatFullContentRefusal, isFullContentRefusal } from '../generative-content-policy.js'
import type { getModelTierRuntime } from '../credits.js'
import { readWeightedRoutes } from '../model-weighted-config.js'
import { decryptSecret } from '../secret-box.js'
import { env } from '../../config/env.js'
import { prisma } from '../prisma.js'
import { applySessionToolPolicy, getAgentDefinition, getToolsForAgent } from './agents.js'
import { resolveAgent2FeatureFlags } from '../agent2-feature-flags.js'
import { declineBatch, pendingBatch, recordWritePart, repeatedWritePart, type WriteBatches } from './write-batch-progress.js'
import { reportGuidance, reportText } from './report-continuation.js'
import { isBodyWriteAction } from './chapter-write-target.js'
import { resolveBodyWriteChapter } from './tools/chapter-tools.js'
import { draftContext, type ReplacementDraft } from './replacement-draft.js'
import { handleToolCall } from './loop.js'
import { legacyReplacementStep, legacyReplacementTarget, reviewPreflightArgs } from './legacy-replacement.js'
import { toOpenAITools } from './tools/registry.js'
import type { ToolContext } from './tools/types.js'
import { intersectToolAuthority, snapshotToolAuthority } from './tool-authority.js'
import { unsettledProposals } from './unsettled-proposal.js'
import { consumeTextRequestRecovery, createTextRequestTrace, textRequestsFinished, withTextRequestTrace } from '../text-request-trace.js'
import { argumentRecoveryExhausted, recoveryExhausted, argumentRepairGuidance, cutoffRecoveryTactics, nativeCallTactics, nativeCutoffTactics, withCutoffRecovery, pendingDraftRepair, draftCutoffRecovery, argumentRepairTools, correctingToolInput, hasRejectedToolBatch, isDraftReferenceRead, nativeRepairTools, toolTurnHistory, withArgumentRepair } from './tool-turn-history.js'
import {
  planInRunCompaction,
  fitAgentOutputTokens,
  estimateChatMessagesTokens,
  estimateToolDefinitionTokens,
  resolveAgentContextBudget,
  resolveSessionContextWindow,
} from './context-budget.js'

/**
 * 子 Agent 内嵌执行引擎（codex/Zcode 模式）：
 * 主 run 通过 subagent_run / subagent_delegate 工具同步调用子 Agent，子 Agent 在父 run
 * 上下文内跑一个精简工具循环——不建独立会话、不建独立 run、不新开任务窗口。
 * - 事件与工具卡片带 subagentCallId 归属标记，前端嵌套分组进子 Agent 容器
 * - 写操作沿用会话工具策略与审批闸，审批透传到父 run（waitForApproval keyed by 父 runId）
 * - 结束后返回纯文本工作报告，由主 Agent 审查整合后再向作者汇报
 * - 每次调用落一条 agent_subtask_runs，供管理面板查看调用历史与统计
 */

/** 全局并发上限：所有用户同时内嵌执行的子 Agent 数（主 Agent 本身也可以并行跑多个 run） */
const SUBAGENT_CONCURRENCY_LIMIT = 8
export type SubagentInlineParams = {
  /** 归属标记：所属 subagent_run 工具调用的 callId */
  subagentCallId: string
  /** agent_subtask_runs 记录 id（调用前已创建） */
  subtaskRunId: string
  name: string
  role: string
  triggerCondition: string
  /** 定义职责说明（模板 prompt） */
  prompt: string
  /** 本次交给子 Agent 的具体任务 */
  task: string
  mode: AgentExecutionMode
  /** 父 run 上下文：审批、额度、事件总线都挂在父 run 上 */
  parentRunId: string
  sessionId: string
  userId: string
  novelId: string
  chapterId: string | null
  messageId: string
  modelRuntime: Awaited<ReturnType<typeof getModelTierRuntime>>
  /** 最小事件接口：主 run 传入 RunEventBus，工具层用 ctx.emit 包装（结构兼容） */
  bus: { emit: (event: AgentStreamEventBody) => void }
  /** 父 run 的 ToolContext；子执行覆写 mode/callId，并收窄服务端工具授权。 */
  toolContextBase: ToolContext
  sessionPolicy: { toolPolicy: unknown; sandboxMode: string } | null
}

export type SubagentInlineResult = {
  ok: boolean
  unresolvedTextRequest?: true
  /** 因审批拒绝/超时未能完成任务 */
  denied: boolean
  /** 纯文本工作报告（写给主 Agent 审查） */
  report: string
  /** 执行轮数 */
  turns: number
  toolCallCount: number
  usage: AgentTokenUsage
  /** 内部工具调用卡片：随父消息落库与直播（带 subagentCallId 归属标记） */
  extraParts: AgentMessagePart[]
}

function addUsage(total: AgentTokenUsage, delta: AgentTokenUsage) {
  total.promptTokens += delta.promptTokens
  total.completionTokens += delta.completionTokens
  total.totalTokens += delta.totalTokens
}

/** 组装子 Agent 精简循环的初始消息：身份 + 职责边界 + 纪律，再接任务指令 */
function buildSubagentMessages(params: SubagentInlineParams): ChatMessage[] {
  const definition = getAgentDefinition(params.role)
  const systemPrompt = [
    `你是「${params.name}」，写作主控 Agent 内嵌调用的专业子 Agent（角色：${definition.title}）。`,
    ...(params.toolContextBase.contentPolicyEnabled ? [AGENT_CONTENT_POLICY] : []),
    `你的职责边界：${params.prompt}`,
    `主控的调用依据（触发条件）：${params.triggerCondition}`,
    '执行纪律：',
    '- 你没有向作者提问的信道：不要尝试使用 ask_user（不在你的工具列表里），用合理默认假设继续执行，并在报告中说明假设；',
    '- 不要尝试维护待办清单（todo_write 不在你的工具列表里），直接推进工作；',
    '- 中间轮次正文保持为空，只通过工具调用推进；',
    '- 结束时输出一段纯文本完整工作报告：已完成什么、关键结论或改动明细、依据与数据来源、风险与未尽事项。报告写给主 Agent 审查整合用，不要寒暄，不要向作者提问。',
  ].join('\n')
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `请执行以下任务：\n${params.task}\n\n完成后输出完整工作报告。` },
  ]
}

/** 执行子 Agent 精简工具循环，返回报告与内部工具卡片 */
export async function runSubagentInline(params: SubagentInlineParams): Promise<SubagentInlineResult> {
  // Legacy/corrupt stored definitions must not fall back to the unrestricted orchestrator.
  if (!['research', 'continuity', 'quality', 'lore'].includes(params.role)) {
    return {
      ok: false, denied: true, report: '子 Agent 角色无效，未启动；不能回退为主控角色。',
      turns: 0, toolCallCount: 0, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, extraParts: [],
    }
  }
  const parentAuthority = params.toolContextBase.toolAuthority
  const planContentHashes = new Map<string, string>()
  const planSemanticHashes = new Map<string, string>()
  const planReplacementReads: ToolContext['planReplacementReads'] = new Map()
  if (!parentAuthority) {
    return {
      ok: false, denied: true, report: '父任务授权快照缺失，子 Agent 未启动；请由主任务重新核验授权。',
      turns: 0, toolCallCount: 0, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, extraParts: [],
    }
  }
  const definition = getAgentDefinition(params.role)
  const featureFlags = resolveAgent2FeatureFlags(params.userId)
  const scopedTools = getToolsForAgent(definition, params.mode, featureFlags)
  const sandboxMode = params.sessionPolicy?.sandboxMode === 'read_only' || params.sessionPolicy?.sandboxMode === 'full_access'
    ? params.sessionPolicy.sandboxMode
    : 'workspace'
  // 写操作沿用父会话策略：策略为 ask 的工具在子 Agent 内触发审批，透传到父 run 由作者批复
  const tools = intersectToolAuthority(
    applySessionToolPolicy(scopedTools, params.mode, params.sessionPolicy?.toolPolicy, sandboxMode),
    params.mode,
    parentAuthority,
  )
  const toolAuthority = snapshotToolAuthority(tools, params.mode)
  const openAITools = toOpenAITools(tools, { novelId: params.novelId, sequentialWriting: params.toolContextBase.writingScope?.sequentialWriting })

  let modelRuntime = params.modelRuntime
  const messages = buildSubagentMessages(params)
  messages.splice(1, 0, ...await (await import('./goal-runtime.js')).buildGoalContextMessages(params.userId, params.parentRunId))
  const toolTokens = estimateToolDefinitionTokens(openAITools)
  const available = (name: string) => openAITools.some(tool => tool.function.name === name)
  const repairing = (history: ChatMessage[]) => (pendingDraftRepair(history)?.names ?? argumentRepairTools(history)).some(available)
  let replacementDraft: ReplacementDraft | undefined
  let writeBatches: WriteBatches | undefined
  let pendingProtocol = 0
  let unresolvedTextRequest = false
  let turnTrace = createTextRequestTrace()
  const unsettled = () => turnTrace.records.length > 0 && !textRequestsFinished(turnTrace)
  const billingNotice = '子任务仍未交付，用量或费用尚未确认，未重复派发。'
  let reportDraft: string | undefined
  let pendingCorrection = 0
  let emptyCutoff = 0
  const batchGuidance = () => {
    const batch = pendingBatch(writeBatches)
    return batch ? [batch.message] : []
  }
  const requestHistory = (candidate: ChatMessage[]) => withCutoffRecovery(
    withArgumentRepair(replacementDraft ? [...candidate, draftContext(replacementDraft)] : [...candidate, ...batchGuidance()], !pendingDraftRepair(candidate)?.reminded && repairing(candidate)), emptyCutoff)
  const estimate = (candidate: ChatMessage[]) => estimateChatMessagesTokens(requestHistory(candidate)) + toolTokens
  const usage: AgentTokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  const extraParts: AgentMessagePart[] = []
  const executionControl = untilCompletionControl()
  const progress = new Set<string>()
  let stagnantBatches = 0
  let completed = false
  let turns = 0
  let toolCallCount = 0
  let report = ''
  let denied = false

  const emitProgress = (step: number, message: string) => {
    params.bus.emit({ type: 'subagent.progress', messageId: params.messageId, callId: params.subagentCallId, step, message })
  }

  emitProgress(0, `「${params.name}」已接收任务，开始工作`)

  try {
    turnsLoop: while (executionControl.controlPolicy === 'until_completion') {
      params.toolContextBase.signal.throwIfAborted()
      if (turns === 0 && modelRuntime.tier !== 'custom') {
        // A new child draws independently of a weighted parent. Re-read only
        // the connection/pool; the admitted price, protocol and capabilities stay owned here.
        if (modelRuntime.weightedRoute) {
          const primary = await prisma.aiModelConfig.findFirstOrThrow({ where: { ownerUserId: null, tier: modelRuntime.tier, enabled: true },
            select: { provider: true, modelName: true, baseUrl: true, apiKeyCiphertext: true, metadata: true } })
          const { weightedRoute: _parentChoice, ...admitted } = modelRuntime
          modelRuntime = { ...admitted, provider: primary.provider, modelName: primary.modelName, baseUrl: primary.baseUrl ?? env.aiTextBaseUrl,
            apiKey: primary.apiKeyCiphertext ? decryptSecret(primary.apiKeyCiphertext) : env.aiTextApiKey, weightedRoutes: readWeightedRoutes(primary.metadata) }
        }
        modelRuntime = selectWeightedModelRuntime(modelRuntime)
      }
      turns += 1
      emitProgress(turns, `「${params.name}」第 ${turns} 轮：分析任务并选择工具`)
      const maxOutputTokens = Math.min(env.aiTextMaxOutputTokens, modelRuntime.maxOutputTokens ?? env.aiTextMaxOutputTokens)
      const budget = resolveAgentContextBudget(resolveSessionContextWindow(env.agentContextWindowTokens, modelRuntime.contextWindowTokens), maxOutputTokens)
      const inputTokens = estimate(messages)
      const compacted = planInRunCompaction(messages, inputTokens, budget, 8, estimate)
      if (compacted) messages.splice(0, messages.length, ...compacted.messages)
      if ((compacted?.afterTokens ?? inputTokens) > budget.hardRequestTokens) {
        report = '子 Agent 上下文已达到当前模型的安全窗口上限。已完成的工具结果均已保存，主 Agent 可重新读取工作区状态后继续。'
        break
      }

      const pending = pendingDraftRepair(messages) ?? (replacementDraft && { names: [replacementDraft.action], reminded: true }) ?? pendingBatch(writeBatches)
      const correcting = !pending?.reminded && repairing(messages)
      const reminded = !correcting && (pending?.names ?? nativeRepairTools(messages)).some(available)
      const unresolved = Boolean(pending) || reminded || hasRejectedToolBatch(messages)
      const requestMessages = requestHistory(messages)
      turnTrace = createTextRequestTrace()
      const result = await withTextRequestTrace(turnTrace, () => chatWithTools({
        weightedRoute: modelRuntime.weightedRoute, freePromotion: modelRuntime.freePromotion,
        messages: requestMessages,
        ...(pendingProtocol || reminded || correcting && correctingToolInput(messages) ? { toolChoice: 'required' as const } : {}),
        tools: openAITools,
        model: modelRuntime.modelName ?? definition.model,
        providerBaseUrl: modelRuntime.baseUrl,
        providerApiKey: modelRuntime.apiKey,
        provider: modelRuntime.provider,
        reasoningEffort: modelRuntime.reasoningEffort,
        reasoningParameterMode: modelRuntime.reasoningParameterMode,
        toolCallingProtocol: modelRuntime.toolCallingProtocol,
        thinkingEnabled: modelRuntime.thinkingEnabled,
        outputTokenParameter: modelRuntime.outputTokenParameter,
        maxOutputTokens: fitAgentOutputTokens(budget.contextWindowTokens, maxOutputTokens, compacted?.afterTokens ?? inputTokens),
        temperature: 0.6,
        signal: params.toolContextBase.signal,
        usageLog: {
          userId: params.userId,
          action: 'agentSubagentTurn',
          novelId: params.novelId,
          chapterId: params.chapterId,
          targetType: 'agentSubtaskRun',
          targetId: params.subtaskRunId,
          agentRunId: params.parentRunId,
          turn: turns,
          modelTier: modelRuntime.tier,
          multiplierBps: modelRuntime.multiplierBps,
        },
      }))
      addUsage(usage, result.usage)
      if (unsettled()) {
        unresolvedTextRequest = true
        extraParts.push(...unsettledProposals(result.toolCalls, tools, openAITools, params.subagentCallId))
        // A usable final response is evidence even if billing is unresolved.
        // Never advance an incomplete tool batch or mark this turn settled.
        report = !unresolved && !pendingProtocol && !result.toolCalls.length && result.finishReason === 'stop'
          && !containsAgentProtocolInvocation(result.content)
          ? (params.toolContextBase.contentPolicyEnabled && isFullContentRefusal(result.content)
            ? formatFullContentRefusal(result.content)
            : stripAgentProtocolArtifacts(reportText(reportDraft, result.content)).trim() || billingNotice)
          : billingNotice
        break
      }
      if (params.toolContextBase.contentPolicyEnabled && result.finishReason === 'stop' && !result.toolCalls.length && isFullContentRefusal(result.content)) {
        report = formatFullContentRefusal(result.content)
        break
      }

      const effectiveToolCalls = result.toolCalls
      const protocolFailure = !effectiveToolCalls.length && (pendingProtocol || result.finishReason === 'tool_calls' || containsAgentProtocolInvocation(result.content))
      // requestMessages can alias messages. Verify the settled request
      // before appending the response changes its identity.
      const draftCorrection = (correcting || pending && reminded) && !effectiveToolCalls.length
      if (protocolFailure || draftCorrection || result.toolCalls.some(call => call.incomplete) || !effectiveToolCalls.length && result.finishReason === 'length') {
        if (!consumeTextRequestRecovery(result, JSON.stringify(requestMessages), JSON.stringify(openAITools),
          { userId: params.userId, action: 'agentSubagentTurn', targetId: params.subtaskRunId })) {
          unresolvedTextRequest = true
          report = billingNotice
          break
        }
      }
      if (protocolFailure) {
        if (!openAITools.length) {
          report = '本次工具调用未执行，当前子任务没有可用工具。'
          break
        }
        const tactic = nativeCallTactics[pendingProtocol++]
        if (!tactic) {
          report = '子任务没有发出实际调用，相关步骤尚未执行。'
          break
        }
        messages.push({ role: 'system', content: '上次正文中的调用没有执行。' + tactic })
        continue
      }
      if (effectiveToolCalls.length) {
        pendingProtocol = 0
        pendingCorrection = 0
        reportDraft = undefined
      }
      if (!effectiveToolCalls.length && result.finishReason === 'length') {
        const partial = result.content.trim()
        if (partial && !unresolved) {
          const assembled = reportText(reportDraft, partial)
          if (!assembled.trim() || assembled === reportDraft) {
            report = '子任务只重复了同一段截断内容，尚未交付完整报告。'
            break
          }
          reportDraft = assembled
          messages.push({ role: 'assistant', content: partial }, { role: 'system', content: '报告被截断。' + reportGuidance })
          emptyCutoff = 0
        } else {
          const tactic = cutoffRecoveryTactics[emptyCutoff] ?? (pending?.names.some(available) && nativeCutoffTactics[emptyCutoff - cutoffRecoveryTactics.length])
          emptyCutoff++
          if (!tactic) {
            report = '子任务调整输出后仍未产生可用报告，已保留工具回执。'
            break
          }
        }
        continue
      }
      emptyCutoff = 0
      messages.push(...toolTurnHistory(result, effectiveToolCalls))

      if (effectiveToolCalls.length === 0) {
        // Some gateways ignore required tool choice. A prose-only response
        // does not establish that the rejected operation completed.
        if (draftCorrection) {
          const tactic = [argumentRepairGuidance, ...nativeCallTactics][pendingCorrection++]
          if (!tactic) {
            report = '尚未收到可以执行的纠正参数，已保存之前的回执。'
            break
          }
          messages.push({ role: 'system', content: (tactic === argumentRepairGuidance ? '' : tactic) + argumentRepairGuidance })
          continue
        }
        if (unresolved) {
          report = '工具参数尚未完成纠正，未执行该步骤。请根据已保存的回执继续。'
          break
        }
        // 无工具调用的轮次即最终报告
        report = stripAgentProtocolArtifacts(reportText(reportDraft, result.content)).trim()
        completed = Boolean(report)
        break
      }

      emitProgress(turns, `「${params.name}」执行中：${effectiveToolCalls.length} 个工具调用`)

      let batchProgress = false
      for (const call of effectiveToolCalls) {
        if (params.toolContextBase.signal.aborted) {
          throw new DOMException('subagent aborted', 'AbortError')
        }
        const writer = ['chapter_write', 'chapter_append', 'chapter_edit_range', 'plan_save'].includes(call.name) && tools.find(tool => tool.name === call.name)
        let args = writer && reviewPreflightArgs(call, writer, params.toolContextBase.writingScope)
        let boundCall = call
        if (args && isBodyWriteAction(call.name) && (replacementDraft || writeBatches || args.writeBatchId)) {
          const chapterId = await resolveBodyWriteChapter({ ...params.toolContextBase, runId: params.parentRunId,
            inlineChild: true, resolvedWriteChapterId: undefined }, call.name, args)
          if (chapterId && chapterId !== args.chapterId) {
            args = { ...args, chapterId }
            boundCall = { ...call, arguments: JSON.stringify(args) }
          }
        }
        const repeat = args && repeatedWritePart(writeBatches, call.name, args)
        if (repeat) {
          messages.push({ role: 'tool', toolCallId: call.id, content: repeat, argumentRejected: true })
          continue
        }
        const replacement = args ? await legacyReplacementStep(replacementDraft, call.name, args,
          { ...params.toolContextBase, runId: params.parentRunId, planReplacementReads }) : undefined
        if (replacement?.kind === 'defer') {
          if (replacement.draft) replacementDraft = replacement.draft
          messages.push({ role: 'tool', toolCallId: call.id, content: replacement.reason, ...(!replacement.draft ? { argumentRejected: true as const } : {}) })
          continue
        }
        const outcome = await handleToolCall(
          replacement?.kind === 'commit' && args ? { ...call, arguments: JSON.stringify({ ...args, content: replacement.content }) } : boundCall,
          tools,
          { ...params.toolContextBase, modelRuntime, writeBatches, attachmentInputBudgetTokens: budget.hardRequestTokens,
            assembledReplacement: replacement?.kind === 'commit' && replacementDraft ? legacyReplacementTarget(replacementDraft) : undefined,
            planContentHashes, planSemanticHashes, planReplacementReads, mode: params.mode, toolAuthority, callId: call.id },
          params.bus,
          params.messageId,
          params.parentRunId,
          { callId: params.subagentCallId },
        )
        if (args && outcome.part.status === 'denied') writeBatches = declineBatch(writeBatches, call.name, outcome.deniedBatchArgs ?? args)
        if (args && outcome.part.status === 'success') writeBatches = recordWritePart(writeBatches, call.name, args, outcome.part.display)
        if (replacement?.kind === 'commit' && ['success', 'denied'].includes(outcome.part.status)) replacementDraft = undefined
        toolCallCount += 1
        extraParts.push(outcome.part)
        if (outcome.unresolvedTextRequest) {
          unresolvedTextRequest = true
          report = '检查结果或费用尚未确认，已保留原回执，后续步骤未执行。'
          break turnsLoop
        }
        if (outcome.part.status === 'denied') denied = true
        const wrote = observeLegacyContentProgress(progress, outcome.part)
        const verified = outcome.part.status === 'success' && !!outcome.requiredResult && observeRequiredResult(progress, `chapter:${outcome.requiredResult.targetId}`, outcome.requiredResult.contentHash)
        const read = outcome.part.status === 'success' && observeSemanticReadProgress(progress, call.name, outcome.observation, outcome.observedChapterRange)
        const transition = outcome.part.status === 'success' ? outcome.semanticTransition : undefined
        const structure = !!transition && observeSemanticTransition(progress, `structure:${transition.targetId}`, transition.beforeHash, transition.afterHash)
        batchProgress = wrote || verified || read || structure || batchProgress
        messages.push({ role: 'tool', toolCallId: call.id, content: outcome.observation,
          ...(outcome.part.status === 'success' && isDraftReferenceRead(call.name) ? { verifiedRead: true as const } : {}),
          ...(outcome.part.argumentRejected ? { argumentRejected: true as const } : {}) })
      }

      if (!batchProgress && argumentRecoveryExhausted(messages)) {
        report = recoveryExhausted
        break
      }
      const recovery = draftCutoffRecovery(messages)
      if (batchProgress || (!recovery || recovery.replan) && !correctingToolInput(messages)) stagnantBatches = nextStagnantBatch(stagnantBatches, batchProgress)
      if (params.role === 'research' && stagnantBatches >= 4) {
        report = '子 Agent 连续多轮未推进内容或必需成果，已停止重复执行；任务尚未完成，已保存内容保留。'
        break
      }
    }

    if (!report) report = '子 Agent 未产出文本报告。'

    emitProgress(turns + 1, `「${params.name}」${completed ? '工作报告已交给主 Agent 审查' : '尚未完成，已保存进度交给主 Agent 核验'}`)

    return { ok: completed && !denied, denied, report, turns, toolCallCount, usage, extraParts,
      ...(unresolvedTextRequest ? { unresolvedTextRequest: true as const } : {}) }
  } catch (error) {
    // 用户停止（父 run 暂停）原样上抛，由父 run 统一收尾；其余错误转为失败报告（错误即观察）
    if (error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message))) throw error
    if (unsettled()) return { ok: false, denied, report: billingNotice, turns, toolCallCount, usage, extraParts, unresolvedTextRequest: true }
    const message = error instanceof Error ? error.message : String(error)
    console.error('[subagent-runner] 内嵌执行异常', params.subtaskRunId, error)
    return {
      ok: false,
      denied,
      report: `子 Agent 执行过程中发生异常：${message}。已完成的部分可能不完整，请主 Agent 核验工作区状态后再决定是否重试。`,
      turns,
      toolCallCount,
      usage,
      extraParts,
    }
  }
}

/** 全局并发校验：超出上限时拒绝本次调用（错误即观察，不炸 run） */
export async function checkSubagentConcurrency(userId: string): Promise<boolean> {
  const running = await prisma.agentSubtaskRun.count({ where: { userId, status: 'running' } })
  return running < SUBAGENT_CONCURRENCY_LIMIT
}
