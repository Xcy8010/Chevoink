import { currentNativeToolViews, previousImplicitStrictToolViews, readFrozenModelToolViews } from './runtime-tool-view.js'
import { liveAttachmentToolAllowed } from './runtime-live-attachments.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { runtimeError, runtimeJson } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import { preparePricedProviderOperationInTransaction } from './runtime-settlement.js'
import { readEffectiveNativeTooling } from './native-tool-policy.js'
import type { ContextUsage } from '../../../shared/contracts/context-compaction-contracts.js'
import { randomUUID } from 'node:crypto'
import type { RuntimeTx } from './runtime-common.js'

export type ModelExecutionCursor = { expectedRevision: number; expectedHash: string; contextUsage?: ContextUsage }

export async function recordRequestContext(tx: RuntimeTx, token: RunLeaseToken, usage: ContextUsage, source: { operationId: string } | { revision: number }) {
  const operationId = 'operationId' in source ? source.operationId : null
  const eventKey = operationId ? `context-usage:${operationId}` : `context-limit:${runtimeJson({ runId: token.runId, ...source, ...usage }).hash}`
  await tx.agentExecutionOutbox.upsert({ where: { eventKey }, update: {}, create: {
    id: randomUUID(), eventKey, taskRootId: token.taskRootId, runId: token.runId, operationId,
    type: 'execution.context.measured', payload: { ...usage, ...source },
  } })
}
export type FrozenModelRoute = { weightedRoute?: import('../../../shared/contracts/model-weighted-routes.js').WeightedRouteSelection;
  provider: string; model: string; endpoint: string; reasoningEffort: string;
  toolCallingProtocol?: import('../../../shared/contracts/index.js').ToolCallingProtocol }

function toolSubset(value: unknown, available: unknown) {
  if (!Array.isArray(value) || !Array.isArray(available)) return false
  const definitions = new Map(available.map(tool => [tool.function.name, runtimeJson(tool).hash]))
  const names = new Set<string>()
  return value.every(tool => {
    const name = tool?.function?.name
    if (typeof name !== 'string' || names.has(name) || definitions.get(name) !== runtimeJson(tool).hash) return false
    names.add(name)
    return true
  })
}

/** No secret in this digest. The bootstrapper must freeze the same resolved route. */
export function modelRouteRevision(route: FrozenModelRoute): string {
  return runtimeJson({ version: 1, ...route }).hash
}

export async function validateModelCursor(token: RunLeaseToken, cursor: ModelExecutionCursor, input: {
  operationKey: string; parentOperationId?: string; messages: unknown; tools: unknown; tier: string; route: FrozenModelRoute
}) {
  token = { ...token }; cursor = { ...cursor }
  input = { ...input, messages: runtimeJson(input.messages).value, tools: runtimeJson(input.tools).value, route: { ...input.route } }
  if (!Number.isSafeInteger(cursor.expectedRevision) || cursor.expectedRevision < 0 || !/^[a-f0-9]{64}$/.test(cursor.expectedHash)) runtimeError('RUNTIME_STATE_INVALID', '模型轮次位置无效。')
  return withRunLease(token, async tx => {
    const current = await readExecutionStateInTransaction(tx, token.taskRootId)
    const frame = await readExecutionFrame(tx, token.taskRootId, cursor.expectedRevision)
    if (frame.snapshotHash !== cursor.expectedHash || frame.state.phase !== 'idle' || frame.state.pendingOperationId
      || input.operationKey !== `exec:${frame.state.nextOperationSequence}` || input.parentOperationId) runtimeError('RUNTIME_STATE_CONFLICT', '主模型调用必须来自原空闲执行位置。')
    const spec = taskSpecSchema.parse(current.originalSpec)
    const effective = current.frame.state.phase === 'idle' ? await readEffectiveNativeTooling(tx, token, current.configuration, spec) : current.configuration
    const projected = await currentNativeToolViews(effective.tools, spec.scope)
    if (frame.state.liveInputPhase === 'reply' && (!Array.isArray(input.tools) || input.tools.some(tool =>
      !liveAttachmentToolAllowed(frame.state.liveInputAttachments, tool?.function?.name)))) {
      return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '补充消息答复只能请求本次附件读取工具。')
    }
    let tools: unknown = projected
    let previousTools: unknown = previousImplicitStrictToolViews(current.configuration.tools, projected)
    if (current.frame.state.phase === 'awaiting_operation' && current.frame.state.pendingOperationId) {
      const operation = await tx.agentOperation.findUniqueOrThrow({ where: { id: current.frame.state.pendingOperationId } })
      if (operation.kind !== 'provider' || operation.status !== 'prepared' || operation.operationKey !== input.operationKey
        || operation.taskRootId !== token.taskRootId || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash
        || current.frame.revision !== frame.revision + 1
        || runtimeJson(current.frame.state.messages).hash !== runtimeJson(frame.state.messages).hash
        || await tx.agentProviderAttempt.count({ where: { operationId: operation.id, OR: [{ dispatchedAt: { not: null } }, { status: { not: 'prepared' } }] } })) {
        return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原模型请求不能用新工具视图替换或重派。')
      }
      tools = readFrozenModelToolViews(operation.inputSnapshot)
      // Prepared recovery authenticates its complete original request only.
      previousTools = undefined
    }
    const toolHash = runtimeJson(input.tools).hash
    const toolsMatch = previousTools === undefined ? toolHash === runtimeJson(tools).hash
      : toolSubset(input.tools, tools) || toolSubset(input.tools, previousTools)
    if (runtimeJson(input.messages).hash !== runtimeJson(frame.state.messages).hash || !toolsMatch) runtimeError('RUNTIME_IDENTITY_CONFLICT', '模型上下文或工具列表与实际权限或原请求不同。')
    const model = current.configuration.model
    if (model.tier !== input.tier || model.provider !== input.route.provider || model.modelName !== input.route.model
      || model.reasoningEffort !== input.route.reasoningEffort || model.routeRevision !== modelRouteRevision(input.route)) runtimeError('RUNTIME_IDENTITY_CONFLICT', '模型路由与冻结配置不同，不能静默切换供应商或模型。')
    // Never skip the tool-result phase by asking the model again from the same
    // assistant tool-call message. Failure/cancellation observations need receipts too.
    let index = frame.state.messages.length - 1
    while (index >= 0 && frame.state.messages[index].role === 'tool') index--
    const assistant = frame.state.messages[index]
    if (assistant?.role === 'assistant' && assistant.toolCalls?.some(call => !frame.state.messages.slice(index + 1)
      .some(message => message.role === 'tool' && message.toolCallId === call.id))) runtimeError('RUNTIME_TOOL_RESULTS_REQUIRED', '原工具调用尚无完整观察结果，不能跳过。')
    return frame
  })
}

/** Commit before provider admission and HTTP. Replay binds the same pending frame. */
export async function prepareModelCursorOperation(token: RunLeaseToken, cursor: ModelExecutionCursor,
  input: Parameters<typeof preparePricedProviderOperationInTransaction>[2]) {
  token = { ...token }; cursor = { ...cursor }
  input = { ...input, request: runtimeJson(input.request).value, price: { ...input.price } }
  return withRunLease(token, async tx => {
    const frame = await readExecutionFrame(tx, token.taskRootId, cursor.expectedRevision)
    if (frame.snapshotHash !== cursor.expectedHash || frame.state.phase !== 'idle'
      || input.key !== `exec:${frame.state.nextOperationSequence}` || input.parentOperationId) runtimeError('RUNTIME_STATE_CONFLICT', '原模型轮次位置已变化。')
    const operation = await preparePricedProviderOperationInTransaction(tx, token, input)
    const pending = await saveExecutionStateInTransaction(tx, token, { ...cursor, snapshot: { ...frame.state, phase: 'awaiting_operation', pendingOperationId: operation.id,
      turn: frame.state.turn + 1, nextOperationSequence: frame.state.nextOperationSequence + 1 } })
    if (cursor.contextUsage) await recordRequestContext(tx, token, cursor.contextUsage, { operationId: operation.id })
    return { operation, pending }
  })
}
