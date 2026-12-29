import { localStyleSelection } from './style-selection.js'
import { effectView } from './author-updates.js'
import { coverSelectionTurn } from './runtime-cover-contract.js'
import { z } from 'zod'
import type { TaskSpec } from '../../../shared/contracts/index.js'
import type { AgentTool } from './tools/types.js'
import { retainedFindingSchema } from './tools/chapter-arguments.js'
import { durableChatResultSchema, projectDurableAssistantResult, runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { readExecutionFrame } from './runtime-state.js'
import { originalToolParameterSchemas, toOpenAIParameters, toOpenAIToolPresentation } from './tool-schema.js'
import { novelImportArguments } from './tools/import-arguments.js'
import { isResponsesToolRequest } from '../ai-responses-route.js'
import { PERSONALIZATION_TOOL_NAMES } from './personalization-operations.js'
import { effectToolParameters } from './next-prompt.js'

export type NativeToolView = { type: 'function'; function: { name: string; strict?: boolean; description: string; parameters: Record<string, unknown> } }
const simplified = new Set(['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit', 'scene_task_build'])
const retiredFields: Record<string, readonly string[]> = {
  chapter_create: ['content'],
  chapter_write: ['writing'], chapter_append: ['writing'], chapter_edit_range: ['writing'],
  continuity_validate: ['terminalState', 'inheritedProofs', 'terminalPatch'],
  chapter_bridge_commit: ['decisionOnly', 'terminalState', 'exitState', 'lastUnfinishedAction', 'openingStructure', 'endingStructure', 'hookDecision', 'delayedHookReason'],
}
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const properties = (value: Record<string, unknown>) => object(value.properties)


// Exact 941 built-in field. Genuine custom descriptions, item constraints or
// narrower array limits remain part of the original source view.
const retiredRetentionField = z.toJSONSchema(z.array(retainedFindingSchema).max(40).optional().describe('不能安全改动的当前意见逐项留置：continuity 的 reportId 使用工具给出的检查绑定，findingId 为从0开始的索引；quality 使用当前报告ID与意见ID。必须写明具体安全原因，留置不表示问题已修复'), { io: 'input' }) as Record<string, unknown>
delete retiredRetentionField.$schema

/** Presentation only. The verified original configuration remains immutable.
 * Extra user fields and actual input constraints survive; retired platform
 * coordination fields are the only fields removed from these built-ins. */
export function projectNativeToolViews(frozen: readonly NativeToolView[], current: readonly AgentTool[], scope: TaskSpec['scope']): NativeToolView[] {
  const byName = new Map(current.map(tool => [tool.name, tool]))
  return frozen.map(originalDefinition => {
    // A new model request may clarify the old Chat default, without changing
    // the frozen configuration or an already prepared request. Explicit
    // provider/custom strict choices remain authoritative.
    const definition = originalDefinition.function.strict === undefined
      ? { ...originalDefinition, function: { ...originalDefinition.function, strict: false } } : originalDefinition
    const tool = byName.get(definition.function.name)
    if (tool && PERSONALIZATION_TOOL_NAMES.has(tool.name)) {
      // Newly prepared requests describe the current settings. A previously
      // dispatched request still uses its exact stored tool view.
      const presentation = toOpenAIToolPresentation(tool, scope)
      return { ...definition, function: { ...definition.function, ...presentation } }
    }
    if (tool?.name === 'novel_import' && tool.parameters === novelImportArguments && definition.function.strict === false
      && runtimeJson(definition.function.parameters).hash === runtimeJson(toOpenAIParameters(novelImportArguments)).hash) {
      // Only new requests use the compatible view. Prepared requests still use
      // their exact saved definitions and are verified against the old schema.
      const { parameters } = toOpenAIToolPresentation(tool, scope)
      return { ...definition, function: { ...definition.function, parameters } }
    }
    if (tool && (tool.name === 'memory_save' || tool.name === 'memory_search' || tool.name === 'plan_save' || tool.name === 'volume_create') && definition.function.strict === false
      && originalToolParameterSchemas(tool, scope).slice(1).some(schema => runtimeJson(schema).hash === runtimeJson(definition.function.parameters).hash)) {
      // New requests on a built-in legacy contract can use current optional fields. History still uses the exact definition from its own request.
      return { ...definition, function: { ...definition.function, ...toOpenAIToolPresentation(tool, scope) } }
    }
    if (!tool || !simplified.has(tool.name)) return definition
    const next = toOpenAIToolPresentation(tool, scope), original = definition.function.parameters
    const old = properties(original), present = properties(next.parameters)
    if (tool.name === 'scene_task_build') {
      const oldTasks = object(old.tasks), currentTasks = object(present.tasks)
      // Only the exact former built-in four-scene cap is retired. Custom
      // item contracts and tighter bounds remain part of the source view.
      if (runtimeJson(oldTasks).hash === runtimeJson({ ...currentTasks, maxItems: 4 }).hash) {
        return { ...definition, function: { ...definition.function, description: next.description,
          parameters: { ...original, properties: { ...old, tasks: currentTasks } } } }
      }
      return definition
    }
    const removed = new Set(retiredFields[tool.name])
    const custom = Object.fromEntries(Object.entries(old).filter(([key]) => !(key in present) && !removed.has(key)))
    const fields = Object.fromEntries(Object.entries(present).map(([key, value]) => {
      const retiredPlatformLimit = key === 'retainedFindings' && old[key] && runtimeJson(old[key]).hash === runtimeJson(retiredRetentionField).hash
      return [key, old[key] && !retiredPlatformLimit && runtimeJson(old[key]).hash !== runtimeJson(value).hash
        ? { allOf: [value, old[key]] } : value]
    }))
    const legacySummary = tool.name === 'chapter_bridge_commit'
      && Object.keys(old).some(key => removed.has(key))
      && runtimeJson(old.chapterSummary ?? null).hash === runtimeJson({ type: 'string', minLength: 1, maxLength: 2000 }).hash
    const required = [...new Set([...(Array.isArray(next.parameters.required) ? next.parameters.required as string[] : []),
      ...(Array.isArray(original.required) ? original.required.filter((key): key is string => typeof key === 'string' && (key in custom || key in present) && !(legacySummary && key === 'chapterSummary')) : [])])]
    const parameters: Record<string, unknown> = { ...original, ...next.parameters, ...(original.additionalProperties === false ? { additionalProperties: false } : {}), properties: { ...fields, ...custom } }
    delete parameters.required
    if (required.length) parameters.required = required
    return { ...definition, function: { ...definition.function, description: next.description, parameters } }
  })
}

export function usesCurrentNativeView(action: string): boolean { return simplified.has(action) || action === 'plan_save' }

export function toolWithNativeView<T extends Pick<AgentTool, 'name' | 'parameters'>>(tool: T, definition: NativeToolView): T {
  if (tool.name !== definition.function.name) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '工具名称与实际模型视图不同。')
  const frozen = z.fromJSONSchema(effectToolParameters(tool.name, definition.function.parameters))
  // Zod intersections intentionally merge object keys, which lets a newly
  // introduced current key bypass an older strict frozen object. Keep the
  // original input for the current parser, but enforce frozen ownership first.
  return { ...tool, parameters: z.unknown().superRefine((input, ctx) => {
    const result = frozen.safeParse(input)
    if (!result.success) for (const issue of result.error.issues) ctx.addIssue({ ...issue })
  }).pipe(tool.parameters) }
}

export async function currentNativeToolViews(frozen: readonly NativeToolView[], scope: TaskSpec['scope']) {
  const { getToolByName } = await import('./tools/registry.js')
  return projectNativeToolViews(frozen, frozen.flatMap(definition => {
    const tool = getToolByName(definition.function.name)
    return tool ? [tool] : []
  }), scope)
}

/** The exact previous Chat presentation: only this release's newly explicit
 * non-strict default is removed. Original explicit choices stay significant. */
export function previousImplicitStrictToolViews(frozen: readonly NativeToolView[], current: readonly NativeToolView[]): NativeToolView[] {
  return current.map(definition => {
    const original = frozen.find(item => item.function.name === definition.function.name)
    if (!original || original.function.strict !== undefined || definition.function.strict !== false) return definition
    const { strict: _strict, ...fn } = definition.function
    return { ...definition, function: fn }
  })
}

export async function needsNativeToolProjection(frozen: readonly NativeToolView[], scope: TaskSpec['scope'], action: string): Promise<boolean> {
  if (!usesCurrentNativeView(action)) return false
  const original = frozen.find(tool => tool.function.name === action)
  const current = previousImplicitStrictToolViews(frozen, await currentNativeToolViews(frozen, scope)).find(tool => tool.function.name === action)
  return !!original && !!current && runtimeJson(original).hash !== runtimeJson(current).hash
}

export function hasRetiredNativeArguments(action: string, args: unknown): boolean {
  // content remains executable when it came from an authenticated historical
  // model view. New views omit it; their own parser owns the input contract.
  if (action === 'chapter_create') return false
  return (retiredFields[action] ?? []).some(key => Object.prototype.hasOwnProperty.call(object(args), key))
}

const functionDefinition = z.object({ name: z.string(), strict: z.boolean().optional(), description: z.string(),
  parameters: z.record(z.string(), z.unknown()) }).strict()
const toolViews = z.array(z.object({ type: z.literal('function'), function: functionDefinition }).strict())
const responsesToolViews = z.array(functionDefinition.extend({ type: z.literal('function') }))
const frozenModelRequest = z.object({ input: z.object({ request: z.object({
  windowSchemas: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).optional(),
  endpoint: z.string().optional(), body: z.record(z.string(), z.unknown()), personalizationMemoryEpoch: z.number().int().nonnegative().optional(),
}) }) })
const successful = z.object({ outcome: z.literal('succeeded'), result: durableChatResultSchema }).strict()

function modelRequestSnapshot(snapshot: unknown) {
  const parsed = frozenModelRequest.safeParse(snapshot)
  if (!parsed.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '原主模型请求快照缺少实际请求体。')
  return parsed.data.input.request
}

export function readPreparedModelRequest(snapshot: unknown) {
  const { endpoint, body, personalizationMemoryEpoch, windowSchemas } = modelRequestSnapshot(snapshot)
  if (!endpoint) return runtimeError('RUNTIME_RECEIPT_INVALID', '原主模型请求快照缺少接口地址。')
  return { endpoint, body, ...(windowSchemas ? { windowSchemas } : {}), ...(personalizationMemoryEpoch === undefined ? {} : { personalizationMemoryEpoch }) }
}

export function readFrozenModelToolViews(snapshot: unknown): NativeToolView[] {
  const { endpoint, body } = modelRequestSnapshot(snapshot)
  if (isResponsesToolRequest(endpoint, body)) {
    const tools = responsesToolViews.safeParse(body.tools ?? [])
    if (!tools.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '原主模型工具视图损坏。')
    return tools.data.map(({ type, ...definition }) => ({ type, function: definition }))
  }
  const tools = toolViews.safeParse(body.tools ?? [])
  if (!tools.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '原主模型工具视图损坏。')
  return tools.data.map(effectView)
}

/** Follow the actual assistant boundary, never a 'latest request' lookup.
 * Source frames, operation/request/result hashes and the result event all
 * authenticate the exact tool list that produced this assistant turn. */
export async function readAssistantModelSnapshot(tx: RuntimeTx, taskRootId: string, frame: Awaited<ReturnType<typeof readExecutionFrame>>) {
  let index = frame.state.messages.length - 1
  while (index >= 0 && frame.state.messages[index].role === 'tool') index--
  const assistant = frame.state.messages[index]
  if (assistant?.role !== 'assistant') return runtimeError('RUNTIME_SOURCE_REQUIRED', '当前工具缺少真实助手调用来源。')
  const prefix = runtimeJson(frame.state.messages.slice(0, index + 1)).hash
  let boundary = frame
  while (boundary.revision > 0) {
    const before = await readExecutionFrame(tx, taskRootId, boundary.revision - 1)
    if (before.state.messages.length > index && runtimeJson(before.state.messages.slice(0, index + 1)).hash === prefix) {
      boundary = before; continue
    }
    if (before.state.phase !== 'awaiting_operation' || !before.state.pendingOperationId
      || before.state.messages.length !== index || runtimeJson(before.state.messages).hash !== runtimeJson(frame.state.messages.slice(0, index)).hash
      || boundary.state.phase !== 'idle' || boundary.state.messages.length !== index + 1) return runtimeError('RUNTIME_SOURCE_REQUIRED', '助手调用未绑定原模型回执帧。')
    const operation = await tx.agentOperation.findFirst({ where: { id: before.state.pendingOperationId, taskRootId, kind: 'provider', parentOperationId: null } })
    if (!operation || operation.operationKey !== `exec:${before.state.nextOperationSequence - 1}` || operation.status !== 'succeeded' || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原助手模型操作缺失或损坏。')
    const attempts = await tx.agentProviderAttempt.findMany({ where: { operationId: operation.id, status: 'succeeded', dispatchedAt: { not: null } }, take: 2 })
    if (attempts.length !== 1) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原助手模型结果不唯一。')
    const attempt = attempts[0], parsed = successful.safeParse(attempt.result)
    if (!parsed.success || !attempt.resultHash || runtimeJson(attempt.result).hash !== attempt.resultHash
      || !attempt.requestSnapshot || runtimeJson(attempt.requestSnapshot).hash !== attempt.requestHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原助手模型请求或结果损坏。')
    const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
    if (!event || event.taskRootId !== taskRootId || event.operationId !== operation.id || event.type !== 'provider.result.recorded'
      || runtimeJson(event.payload).hash !== runtimeJson({ attemptId: attempt.id, status: 'succeeded', resultHash: attempt.resultHash }).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原助手模型结果缺少对应持久事件。')
    const result = parsed.data.result
    const projected = projectDurableAssistantResult(result)
    const legacyProjected = { ...projected } as Record<string, unknown>
    if (result.reasoning === '') delete legacyProjected.reasoning
    if (runtimeJson(projected).hash !== runtimeJson(assistant).hash
      && (result.reasoning !== '' || runtimeJson(legacyProjected).hash !== runtimeJson(assistant).hash)) return runtimeError('RUNTIME_RECEIPT_INVALID', '当前助手调用不是原模型结果。')
    const request = object(object(attempt.requestSnapshot).request)
    const originalRequest = object(object(operation.inputSnapshot).input).request
    if (originalRequest === undefined || originalRequest === null || runtimeJson(request).hash !== runtimeJson(originalRequest).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原助手请求不属于对应模型操作。')
    return operation.inputSnapshot
  }
  return runtimeError('RUNTIME_SOURCE_REQUIRED', '没有产生当前助手调用的模型请求。')
}

export async function readAssistantToolViews(tx: RuntimeTx, taskRootId: string, frame: Awaited<ReturnType<typeof readExecutionFrame>>): Promise<NativeToolView[]> {
  return readFrozenModelToolViews(await readAssistantModelSnapshot(tx, taskRootId, frame))
}

/** The authenticated actual request owns the schema. Execution permission is
 * checked separately against real role/session/delegation grants. */
export async function verifiedAssistantToolViews(tx: RuntimeTx, taskRootId: string, frame: Awaited<ReturnType<typeof readExecutionFrame>>,
  frozen: readonly NativeToolView[], scope: TaskSpec['scope']): Promise<NativeToolView[]> {
  const turn = frame.state.messages.at(-1)
  const selection = localStyleSelection(turn)
  if (selection) {
    await (await import('./style-author.js')).verifyStyleTurn(tx, taskRootId, turn, selection)
    const name = selection.answerOperationId ? 'style_apply' : 'ask_user'
    return frozen.filter(tool => tool.function.name === name).map(tool => {
      const parameters = tool.function.parameters
      if (name !== 'ask_user' || !scope.novelDirectionRequired || !Array.isArray(parameters.required)) return tool
      return { ...tool, function: { ...tool.function, parameters: { ...parameters,
        required: parameters.required.filter(field => field !== 'purpose') } } }
    })
  }
  if (turn?.role === 'assistant' && turn.coverSelectionSource) {
    let start = frame.state.messages.length - 1
    while (start && frame.state.messages[start - 1].role === 'tool') start--
    const replies = frame.state.messages.slice(start, -1)
    const source = await tx.agentOperation.findFirst({ where: { id: turn.coverSelectionSource, taskRootId, kind: 'tool',
      action: 'cover_generate', status: 'succeeded' }, include: { effectReceipt: true } })
    const receipt = source?.effectReceipt
    const generation = z.object({ input: z.object({ callId: z.string() }) }).safeParse(source?.inputSnapshot).data?.input
    const selection = source && receipt && generation && replies.some(message => message.role === 'tool' && message.toolCallId === generation.callId)
      && runtimeJson(source.inputSnapshot).hash === source.inputHash && runtimeJson(receipt.result).hash === receipt.resultHash
      && coverSelectionTurn(source.id, source.inputSnapshot, receipt.result, generation.callId)
    if (!selection || runtimeJson(selection).hash !== runtimeJson(turn).hash)
      return runtimeError('RUNTIME_RECEIPT_INVALID', '封面选择与生成回执不一致。')
    // Only this receipt-bound interaction selects an image. The model's
    // novel-direction questions still require their original purpose.
    return frozen.filter(tool => tool.function.name === 'ask_user').map(tool => {
      const parameters = tool.function.parameters
      if (!scope.novelDirectionRequired || !Array.isArray(parameters.required)) return tool
      return { ...tool, function: { ...tool.function, parameters: { ...parameters,
        required: parameters.required.filter(field => field !== 'purpose') } } }
    })
  }
  const snapshot = await readAssistantModelSnapshot(tx, taskRootId, frame)
  // The author-card executor is discoverable but never a provider-supplied
  // write proposal. Reject it before presenting discretionary session approval.
  const views = readFrozenModelToolViews(snapshot).filter(tool => tool.function.name !== 'style_apply')
  if (frame.state.liveInputPhase === 'reply' || !(scope.cloudToolWindowProtocol || scope.serverToolWindowProtocol || scope.deviceToolWindowProtocol)
    || !views.some(tool => tool.function.name === 'execution_context_read')) return views
  const { windowSchemas } = modelRequestSnapshot(snapshot)
  // Old requests and restricted phases have no catalog evidence. Never infer
  // permission from model text, previous tool names or a different turn.
  if (!windowSchemas) return views
  const source = [...frame.state.messages].reverse().find(message => message.role !== 'tool')
  if (source?.role !== 'assistant') return views
  const missing = new Set(source.toolCalls?.map(call => call.name))
  missing.delete('style_apply')
  for (const tool of views) missing.delete(tool.function.name)
  const candidates = frozen.filter(tool => missing.has(tool.function.name) && Object.prototype.hasOwnProperty.call(windowSchemas, tool.function.name))
  // An existing task may have gained a built-in through its live policy.
  // It must match the same authenticated schema as a frozen definition.
  for (const name of missing) {
    if (!Object.prototype.hasOwnProperty.call(windowSchemas, name) || candidates.some(tool => tool.function.name === name)) continue
    const { getToolByName, toOpenAITools } = await import('./tools/registry.js')
    const tool = getToolByName(name)
    if (tool) candidates.push(toOpenAITools([tool], scope)[0])
  }
  if (!candidates.length) return views
  const restored = await currentNativeToolViews(candidates, scope)
  return views.concat(restored.filter(tool => runtimeJson(tool.function.parameters).hash === windowSchemas[tool.function.name]))
}
