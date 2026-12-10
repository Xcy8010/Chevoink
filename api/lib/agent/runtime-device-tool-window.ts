import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { chooseDeviceToolWindow, type DeviceToolWindow, type DeviceToolWindowWork } from '../../../shared/contracts/agent-device-tool-window.js'
import { taskSpecSchema, type TaskSpec } from '../../../shared/contracts/task-spec-contracts.js'
import type { OpenAIToolDefinition } from '../ai-service.js'
import { estimateToolDefinitionTokens } from './context-budget.js'
import { readEffectiveNativeTooling } from './native-tool-policy.js'
import { runtimeError, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { agentReviewReadbackEnabled } from './chapter-review-rollout.js'
import { currentNativeToolViews } from './runtime-tool-view.js'

const namedToolLimit = 2400
type RuntimeExecution = Awaited<ReturnType<typeof readExecutionStateInTransaction>>
type ProjectedToolAuth = { name: string; permission: string; alwaysConfirm: boolean }
type RequestedTools = { current: string[]; recent: string[] }
const selectionInput = z.object({ input: z.object({ normalization: z.object({ sourceRevision: z.number().int().nonnegative() }) }) })
const previousSelectionInput = z.object({ input: z.object({ callId: z.string(), normalization: z.object({ sourceRevision: z.number().int().nonnegative(), sourceSnapshotHash: z.string() }) }) })
const selectionOutput = z.object({ toolResult: z.object({ deviceRequestedTools: z.array(z.string().min(1)) }) })

export function deviceToolWork(tools: readonly OpenAIToolDefinition[], authority: readonly ProjectedToolAuth[],
  task: TaskSpec, requested?: RequestedTools): DeviceToolWindowWork | null {
  if (!(task.scope.deviceToolWindowProtocol || task.scope.cloudToolWindowProtocol) || !authority.some(grant => grant.name === 'execution_context_read'
    && grant.permission === 'allow' && !grant.alwaysConfirm) || !tools.some(tool => tool.function.name === 'execution_context_read')) return null
  if (estimateToolDefinitionTokens([...tools]) <= namedToolLimit) return null
  const definitions = tools.map(tool => ({ name: tool.function.name, estimatedTokens: estimateToolDefinitionTokens([tool]) }))
  const sizes = new Map(definitions.map(tool => [tool.name, tool.estimatedTokens]))
  const readerSize = sizes.get('execution_context_read') ?? 0
  const primary = task.intent === 'plan' ? ['plan_read', 'plan_save'] : []
  const current = new Set([...(requested?.current ?? []), ...primary].filter(name => sizes.has(name)))
  let used = readerSize + [...current].reduce((sum, name) => sum + (sizes.get(name) ?? 0), 0)
  const recent = requested?.recent.filter(name => {
    const size = sizes.get(name)
    if (!size || current.has(name) || (used + size > namedToolLimit && used !== readerSize)) return false
    used += size
    return true
  }) ?? []
  const focus = task.intent === 'write' || task.intent === 'revise' ? 'manuscript'
    : task.intent === 'research_analysis' ? 'research' : 'general'
  return {
    viewHash: runtimeJsonHash(tools), focus, requested: [...current, ...recent], tokenAllowance: namedToolLimit,
    tools: definitions,
  }
}

async function readPreviousRequestedDeviceTools(tx: RuntimeTx, taskRootId: string, frame: RuntimeExecution['frame']) {
  const messages = frame.state.messages
  let index = messages.length - 1
  while (index >= 0 && messages[index].role !== 'assistant') index--
  const last = messages[index]
  const successfulCalls = new Set(messages.slice(index + 1).flatMap(message => message.role === 'tool' ? [message.toolCallId] : []))
  const readers = last?.role === 'assistant' ? last.toolCalls?.filter(call =>
    call.name === 'execution_context_read' && successfulCalls.has(call.id)).map(call => call.id) ?? [] : []
  if (!readers.length) return []
  const receipts = await tx.agentOperation.findMany({
    where: { taskRootId, action: 'execution_context_read', status: 'succeeded', OR: readers.map(id => ({
      inputSnapshot: { path: ['input', 'callId'], equals: id },
    })) }, include: { effectReceipt: true },
  })
  const names: string[] = []
  for (const operation of receipts) {
    const input = previousSelectionInput.safeParse(operation.inputSnapshot)
    const output = selectionOutput.safeParse(operation.effectReceipt?.result)
    if (!input.success || !output.success || input.data.input.normalization.sourceRevision + 2 > frame.revision) continue
    if (runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash || runtimeJsonHash(operation.effectReceipt!.result) !== operation.effectReceipt!.resultHash) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具列表回执已损坏。')
    }
    const source = await readExecutionFrame(tx, taskRootId, input.data.input.normalization.sourceRevision)
    if (source.snapshotHash !== input.data.input.normalization.sourceSnapshotHash) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具目录回执与已保存来源不符。')
    }
    if (source.state.turn !== frame.state.turn) continue
    const sourceMessages = source.state.messages
    let sourceIndex = sourceMessages.length - 1
    while (sourceIndex >= 0 && sourceMessages[sourceIndex].role === 'tool') sourceIndex--
    if (sourceMessages[sourceIndex]?.role !== 'assistant' || runtimeJsonHash(sourceMessages[sourceIndex]) !== runtimeJsonHash(last)) continue
    names.push(...output.data.toolResult.deviceRequestedTools)
  }
  return [...new Set(names)]
}

export async function readRequestedDeviceTools(tx: RuntimeTx, taskRootId: string, frame: RuntimeExecution['frame'], scope: TaskSpec['scope']): Promise<RequestedTools> {
  const current = await readPreviousRequestedDeviceTools(tx, taskRootId, frame)
  if (!scope.cloudToolWindowProtocol && !agentReviewReadbackEnabled(scope)) return { current, recent: [] }
  // A verified catalog request stays useful after the next model turn. The
  // current grant still decides what can appear and what can execute.
  const receipts = await tx.agentOperation.findMany({
    where: { taskRootId, action: 'execution_context_read', status: 'succeeded',
      inputSnapshot: { path: ['input', 'args', 'toolNames'], not: Prisma.AnyNull } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 24, include: { effectReceipt: true },
  })
  const names = new Set<string>()
  for (const operation of receipts) {
    const input = selectionInput.safeParse(operation.inputSnapshot)
    const output = selectionOutput.safeParse(operation.effectReceipt?.result)
    if (!input.success || !output.success || input.data.input.normalization.sourceRevision + 2 > frame.revision) continue
    if (runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash || runtimeJsonHash(operation.effectReceipt!.result) !== operation.effectReceipt!.resultHash) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具列表回执已损坏。')
    }
    for (const name of output.data.toolResult.deviceRequestedTools) names.add(name)
  }
  return { current, recent: [...names] }
}

/** No messages, definitions, credentials or model inputs cross the device
 * boundary here. The Worker chooses a window from the authoritative metadata. */
export function readDeviceModelToolWork(lease: RunLeaseToken, cursor: { revision: number; snapshotHash: string }) {
  return withRunLease(lease, async tx => {
    const execution = await readExecutionStateInTransaction(tx, lease.taskRootId)
    const { frame } = execution
    if (frame.revision !== cursor.revision || frame.snapshotHash !== cursor.snapshotHash || frame.state.phase !== 'idle') {
      return runtimeError('RUNTIME_STATE_CONFLICT', '原模型位置已变化。')
    }
    const original = taskSpecSchema.parse(execution.originalSpec)
    if (!original.scope.deviceToolWindowProtocol || frame.state.liveInputPhase === 'reply') return null
    const tooling = await readEffectiveNativeTooling(tx, lease, execution.configuration, original)
    const tools = await currentNativeToolViews(tooling.tools, original.scope)
    return deviceToolWork(tools, tooling.toolAuthority, original, await readRequestedDeviceTools(tx, lease.taskRootId, frame, original.scope))
  })
}

export function applyDeviceModelToolWindow(tools: OpenAIToolDefinition[], selection: DeviceToolWindow | undefined,
  work: DeviceToolWindowWork | null) {
  if (!work) return { tools, note: undefined }
  const expected = chooseDeviceToolWindow(work)
  if (selection && (work.viewHash !== selection.viewHash || expected.names.join('\n') !== selection.names.join('\n'))) {
    return runtimeError('RUNTIME_STATE_CONFLICT', '设备选择与原工具权限或执行位置不一致。')
  }
  const names = new Set(expected.names)
  return { tools: tools.filter(tool => names.has(tool.function.name)),
    note: expected.names.length < work.tools.length ? [
      '工具目录。已提供定义的可直接调用，其余用 execution_context_read 的 toolNames 加载。',
      work.tools.map(tool => tool.name).join('、'),
    ].join('\n') : undefined }
}
