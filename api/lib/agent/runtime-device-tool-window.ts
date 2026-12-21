import { requestedRepairTools } from './tool-turn-history.js'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { chooseDeviceToolWindow, type DeviceToolWindow, type DeviceToolWindowWork } from '../../../shared/contracts/agent-device-tool-window.js'
import { taskSpecSchema, type TaskSpec } from '../../../shared/contracts/task-spec-contracts.js'
import type { OpenAIToolDefinition } from '../ai-service.js'
import { requiresManuscriptDelivery } from './task-spec.js'
import { parseAuthorWritingRequest } from './author-writing-request.js'
import { estimateToolDefinitionTokens } from './context-budget.js'
import { readEffectiveNativeTooling } from './native-tool-policy.js'
import { runtimeError, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame, readExecutionStateInTransaction } from './runtime-state.js'
import { agentReviewReadbackEnabled } from './chapter-review-rollout.js'
import { currentNativeToolViews } from './runtime-tool-view.js'

const namedToolLimit = 2400
// Keep definitions for the complete write → review → update cycle in a
// stable order. This is a view of the effective catalog, never a new grant.
const chapterTools = ['chapter_read', 'chapter_write', 'chapter_review_batch', 'chapter_create', 'chapter_append',
  'plan_read', 'skill_load', 'memory_search', 'memory_save', 'chapter_edit_range', 'continuity_validate',
  'quality_analyze', 'creative_critique', 'novel_get_context']
type RuntimeExecution = Awaited<ReturnType<typeof readExecutionStateInTransaction>>
type ProjectedToolAuth = { name: string; permission: string; alwaysConfirm: boolean }
type RequestedTools = { current: string[]; recent: string[] }
const selectionInput = z.object({ input: z.object({ normalization: z.object({ sourceRevision: z.number().int().nonnegative() }) }) })
const previousSelectionInput = z.object({ input: z.object({ callId: z.string(), normalization: z.object({ sourceRevision: z.number().int().nonnegative(), sourceSnapshotHash: z.string() }) }) })
const selectionOutput = z.object({ toolResult: z.object({ deviceRequestedTools: z.array(z.string().min(1)) }) })

/** A legacy plan label can refer to writing from an outline. Use the same
 * affirmative evidence as new tasks for presentation only. Never change a
 * stored task, its authority, the saved tool catalog or an admitted request. */
export function draftDeliveryTarget(task: TaskSpec): 'outline' | 'chapter' | undefined {
  if (task.intent !== 'plan') return task.scope.authorEffects?.manuscript ? 'chapter' : undefined
  const [goal] = task.goals
  if (!task.scope.authorEffects && !task.authorization && !task.writingPacing && task.goals.length === 1 && goal && goal.length < 1000) {
    const effects = parseAuthorWritingRequest(goal).evidence.operations.filter(op => op.accepted && op.polarity === 'affirmative')
    if (effects.some(op => op.kind === 'write') && !effects.some(op => op.kind === 'artifact')) return 'chapter'
  }
  return 'outline'
}

export function deviceToolWork(tools: readonly OpenAIToolDefinition[], authority: readonly ProjectedToolAuth[],
  task: TaskSpec, requested?: RequestedTools, contextWindowTokens = 0): DeviceToolWindowWork | null {
  if (!(task.scope.deviceToolWindowProtocol || task.scope.cloudToolWindowProtocol) || !authority.some(grant => grant.name === 'execution_context_read'
    && grant.permission === 'allow' && !grant.alwaysConfirm) || !tools.some(tool => tool.function.name === 'execution_context_read')) return null
  if (estimateToolDefinitionTokens([...tools]) <= namedToolLimit) return null
  const definitions = tools.map(tool => ({ name: tool.function.name, estimatedTokens: estimateToolDefinitionTokens([tool]) }))
  const sizes = new Map(definitions.map(tool => [tool.name, tool.estimatedTokens]))
  const readerSize = sizes.get('execution_context_read') ?? 0
  const delivery = draftDeliveryTarget(task)
  // The fallback intent is also 'write' for greetings and advice. Respect
  // the task's no-delivery pacing before prioritizing the manuscript tools.
  // Long-running tasks may predate explicit manuscript delivery. An actual
  // request for an available draft writer is enough to keep the working set
  // visible on large windows, without changing delivery or write authority.
  const writing = task.intent === 'write' && contextWindowTokens >= 102400
    && [...(requested?.current ?? []), ...(requested?.recent ?? [])].some(name =>
      sizes.has(name) && ['chapter_write', 'chapter_append', 'chapter_edit_range'].includes(name))
  const manuscript = requiresManuscriptDelivery(task) || delivery === 'chapter' || writing
  const primary = delivery === 'outline' ? ['plan_read', 'plan_save'] : []
  const current = new Set([...(requested?.current ?? []), ...primary].filter(name => name !== 'execution_context_read' && sizes.has(name)))
  let used = readerSize + [...current].reduce((sum, name) => sum + (sizes.get(name) ?? 0), 0)
  // A reordered lookup of the same catalog used to evict a different subset
  // on every turn. Keep explicit requests first, then pack the verified
  // working set in catalog order. Never introduce a grant through this hint.
  const seen = new Set(requested?.recent)
  const cover = seen.has('cover_apply') && (seen.has('ask_user') || seen.has('view_image'))
  if (!cover && task.intent === 'review' && sizes.has('creative_critique')) seen.add('creative_critique')
  if (cover) seen.add('novel_get_context')
  // A batch needs to be discoverable *before* the model chooses a single
  // review. Only offer a definition already present in this effective scope.
  if (manuscript && !cover && sizes.has('chapter_review_batch')) {
    // Keep creation, saving and reading usable in the same window as the
    // initial review. Prioritize the actual writing tools on tight budgets.
    seen.add('chapter_read').add('chapter_write').add('chapter_review_batch')
    if (task.intent !== 'revise') seen.add('chapter_create')
  }
  // Bound the extra definitions on small contexts. Explicit one-turn
  // requests still take precedence, even if they consume the entire window.
  const tokenAllowance = manuscript && !cover
    ? Math.max(namedToolLimit, Math.min(6400, Math.floor(contextWindowTokens / 16))) : namedToolLimit
  if (tokenAllowance > namedToolLimit) {
    for (const name of chapterTools) {
      if (name !== 'chapter_create' || task.intent !== 'revise') seen.add(name)
    }
  }
  const priority = cover ? ['cover_apply', 'novel_get_context']
    : manuscript ? chapterTools : []
  const recent = [...new Set([...priority, ...sizes.keys()])].filter(name => {
    if (!seen.has(name) || name === 'execution_context_read') return false
    const size = sizes.get(name)
    if (!size || current.has(name) || (used + size > tokenAllowance && used !== readerSize)) return false
    used += size
    return true
  })
  const focus = manuscript ? 'manuscript'
    : task.intent === 'research_analysis' ? 'research' : 'general'
  return {
    viewHash: runtimeJsonHash(tools), focus, requested: [...current, ...recent], tokenAllowance,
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
  const current = [...new Set([...requestedRepairTools(frame.state.messages), ...await readPreviousRequestedDeviceTools(tx, taskRootId, frame)])]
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
    return deviceToolWork(tools, tooling.toolAuthority, original, await readRequestedDeviceTools(tx, lease.taskRootId, frame, original.scope),
      execution.configuration.model.contextWindowTokens)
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
      '工具目录仅供选择，不是待办或授权。按作者当下要求行动。直接答复或举例时沿用原作具体设定，涉及改动以最近确认的内容为准，资料够用就直接回答，不擅自写入。只要求聊天交付时，遵照人称、字数和句数直接给出成稿，不调用工具。确需操作时可调用已提供定义的工具，其余用 execution_context_read 的 toolNames 加载。',
      '尚未加载：' + work.tools.filter(tool => !names.has(tool.name)).map(tool => tool.name).join('、'),
    ].join('\n') : undefined }
}
