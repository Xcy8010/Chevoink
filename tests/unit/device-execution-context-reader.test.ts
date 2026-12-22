import { beforeEach, expect, it, vi } from 'vitest'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { toOpenAIParameters, toOpenAIToolPresentation } from '../../api/lib/agent/tool-schema.js'
import { toolWithNativeView } from '../../api/lib/agent/runtime-tool-view.js'
import { deviceExecutionContextReadTool, executionContextReadForTask, executionContextReadTool } from '../../api/lib/agent/tools/task-context-tools.js'
import { normalizeToolInput } from '../../api/lib/agent/tools/input-validation.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'

const { durableRead, readState, effectiveTooling } = vi.hoisted(() => ({
  durableRead: vi.fn(),
  readState: vi.fn(),
  effectiveTooling: vi.fn(),
}))
vi.mock('../../api/lib/agent/tools/durable-read.js', () => ({ executeDurableRead: durableRead }))
vi.mock('../../api/lib/agent/runtime-state.js', async original => ({ ...await original<object>(), readExecutionStateInTransaction: readState }))
vi.mock('../../api/lib/agent/native-tool-policy.js', async original => ({ ...await original<object>(), readEffectiveNativeTooling: effectiveTooling }))

const original = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt: '查看样稿' })
const task = { ...original, scope: { ...original.scope, deviceToolWindowProtocol: 1 as const } }
const root = { executionLocation: 'device', placementProtocolVersion: 1 }
const configuration = {}
const tx = {}
const cv = {
  durableRead: {
    lease: { taskRootId: 'root', runId: 'run', userId: 'owner', device: { deviceId: 'device', tokenVersion: 3 } },
  },
} as ToolContext
const availableNames = { toolNames: ['chapter_read', 'plan_read'] }
const args = { toolNames: ['chapter_read', 'chapter_write', 'chapter_read', 'unknown', 'plan_read'] }
const archiveFrame = { revision: 1, hash: 'a'.repeat(64), messageIndex: 0 }
const archiveOperation = { operationId: 'operation', resultHash: 'b'.repeat(64) }

beforeEach(() => {
  vi.resetAllMocks()
  readState.mockResolvedValue({ configuration, root, originalSpec: task })
  effectiveTooling.mockResolvedValue({ toolAuthority: [
    { name: 'chapter_read', permission: 'allow' },
    { name: 'chapter_write', permission: 'deny' },
    { name: 'plan_read', permission: 'ask' },
  ] })
  durableRead.mockImplementation(async (_, _action, requested, normalize, read) => {
    expect(normalize(requested)).toEqual(requested)
    return read(tx)
  })
})

it('freezes the variant only for a device task with the original protocol marker', () => {
  for (const reader of [executionContextReadForTask(task.scope, false), executionContextReadForTask(original.scope, true)]) {
    expect(reader.parameters).toBe(executionContextReadTool.parameters)
    expect(reader.description).toBe(executionContextReadTool.description)
    expect(reader.parameters.safeParse(availableNames).success).toBe(false)
  }
  const reader = executionContextReadForTask(task.scope, true)
  expect(reader.parameters).toBe(deviceExecutionContextReadTool.parameters)
  expect(reader.name).toBe(executionContextReadTool.name)
  expect(reader.title).toBe(executionContextReadTool.title)
  expect(reader.readOnly).toBe(true)
})

it('accepts both archive forms and tool names separately through the actual published tool schema', () => {
  const reader = executionContextReadForTask(task.scope, true)
  const frozen = toolWithNativeView(reader, { type: 'function', function: {
    name: reader.name, description: reader.description, parameters: toOpenAIParameters(reader.parameters),
  } })
  expect(frozen.parameters.parse(archiveFrame)).toEqual({ ...archiveFrame, offset: 0, limit: 8000 })
  expect(frozen.parameters.parse(archiveOperation)).toEqual({ ...archiveOperation, offset: 0, limit: 8000 })
  expect(frozen.parameters.parse(availableNames)).toEqual(availableNames)
  expect(frozen.parameters.parse(normalizeToolInput(reader, { ...archiveFrame, operationId: ' ' })))
    .toEqual({ ...archiveFrame, offset: 0, limit: 8000 })
  for (const mixed of [
    { ...archiveFrame, ...archiveOperation }, { ...archiveFrame, ...availableNames },
    { ...archiveOperation, ...availableNames }, { ...availableNames, offset: 0 }, { ...availableNames, limit: 1 },
    { toolNames: [] }, { toolNames: Array(17).fill('chapter_read') }, { toolNames: ['a b'] },
  ]) expect(frozen.parameters.safeParse(mixed).success).toBe(false)
})

it('publishes the complete, separate parameter sets instead of a mostly optional record', () => {
  for (const device of [false, true]) {
    const reader = executionContextReadForTask(task.scope, device)
    const expected = [['revision', 'hash', 'messageIndex'], ['operationId', 'resultHash']]
    if (device) expected.push(['toolNames'])
    const presentation = toOpenAIToolPresentation(reader, task.scope)
    const variants = presentation.parameters.anyOf as Array<{ required: string[] }>
    expect(variants?.map(item => item.required)).toEqual(expected)
    const view = toolWithNativeView(reader, { type: 'function', function: { name: reader.name, ...presentation } })
    expect(view.parameters.safeParse({ ...archiveFrame, ...archiveOperation }).success).toBe(false)
    expect(view.parameters.safeParse({ operationId: 'operation' }).success).toBe(false)
    expect(view.parameters.safeParse({ ...archiveOperation, offset: 8 }).success).toBe(true)
    expect(view.parameters.safeParse({ ...archiveFrame, limit: 400 }).success).toBe(true)
    expect(view.parameters.safeParse(availableNames).success).toBe(device)
  }
})

it('records only deduplicated current authorized names through the existing read receipt', async () => {
  await expect(deviceExecutionContextReadTool.execute(cv, args)).resolves.toEqual({
    output: JSON.stringify(availableNames), summary: '回读本任务可用工具', deviceRequestedTools: availableNames.toolNames,
  })
  expect(durableRead).toHaveBeenCalledWith(cv, 'execution_context_read', args, expect.any(Function), expect.any(Function))
  expect(readState).toHaveBeenCalledWith(tx, 'root')
  expect(effectiveTooling).toHaveBeenCalledWith(tx, cv.durableRead!.lease, configuration, expect.objectContaining({ scope: task.scope }), 'share')
})

it.each([
  [{ executionLocation: 'cloud', placementProtocolVersion: 1 }, task],
  [{ executionLocation: 'device', placementProtocolVersion: 1 }, original],
])('requires the canonical placement and original marker inside the receipt transaction', async (placed, spec) => {
  readState.mockResolvedValue({ configuration, root: placed, originalSpec: spec })
  await expect(deviceExecutionContextReadTool.execute(cv, args)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
  expect(effectiveTooling).not.toHaveBeenCalled()
})

it('rejects a cloud caller before opening the durable read', async () => {
  await expect(deviceExecutionContextReadTool.execute({ ...cv, durableRead: undefined }, args)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
  expect(durableRead).not.toHaveBeenCalled()
})

it('allows discovery on new unplaced Studio roots only for the original server lease', async () => {
  const unplaced = { executionLocation: null, placementProtocolVersion: null }
  const spec = { ...original, scope: { ...original.scope, agentWritingProtocol: 1 as const, serverToolWindowProtocol: 1 as const } }
  const lease = { ...cv.durableRead!.lease, device: undefined }
  const server = { ...cv, durableRead: { ...cv.durableRead!, lease } }
  const reader = executionContextReadForTask(spec.scope, false)
  expect(reader.parameters.safeParse(args).success).toBe(true)
  expect(executionContextReadForTask(original.scope, false).parameters.safeParse(args).success).toBe(false)
  readState.mockResolvedValue({ configuration, root: unplaced, originalSpec: spec })
  await expect(reader.execute(server, args)).resolves.toMatchObject({ deviceRequestedTools: availableNames.toolNames })
  await expect(reader.execute(cv, args)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
  const child = { ...server, durableRead: { ...server.durableRead, lease: { ...lease, parent: {} } } } as ToolContext
  await expect(reader.execute(child, args)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
  for (const placed of [{ ...unplaced, executionLocation: 'cloud' }, { ...unplaced, placementProtocolVersion: 1 }]) {
    readState.mockResolvedValue({ configuration, root: placed, originalSpec: spec })
    await expect(reader.execute(server, args)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
  }
  expect(effectiveTooling).toHaveBeenCalledTimes(1)
})
