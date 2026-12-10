import { expect, it } from 'vitest'
import { deviceToolWork } from '../../api/lib/agent/runtime-device-tool-window.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { chooseDeviceToolWindow, describeDeviceToolWindow, type DeviceToolWindowWork } from '../../shared/contracts/agent-device-tool-window.js'

const work: DeviceToolWindowWork = {
  viewHash: 'a'.repeat(64),
  focus: 'manuscript',
  requested: [],
  tokenAllowance: 1300,
  tools: [
    { name: 'web_read', estimatedTokens: 650 },
    { name: 'chapter_read', estimatedTokens: 160 },
    { name: 'chapter_write', estimatedTokens: 380 },
    { name: 'execution_context_read', estimatedTokens: 690 },
  ],
}

it('loads complete core definitions within the current budget and keeps other grants discoverable', () => {
  const selection = chooseDeviceToolWindow(work)
  expect(selection).toEqual({ viewHash: work.viewHash, names: ['chapter_read', 'chapter_write', 'execution_context_read'] })
  expect(describeDeviceToolWindow(work.tools.map(tool => tool.name), selection.names)).toMatch(/web_read[\s\S]*toolNames/)
})

it('prioritizes actual manuscript writes over auxiliary tools when the window is tight', () => {
  const tools = [...work.tools, { name: 'chapter_create', estimatedTokens: 490 },
    { name: 'chapter_append', estimatedTokens: 200 }, { name: 'todo_write', estimatedTokens: 420 }]
  const selection = chooseDeviceToolWindow({ ...work, tools })
  expect(selection.names).toEqual(['chapter_read', 'chapter_write', 'execution_context_read'])
  expect(describeDeviceToolWindow(tools.map(tool => tool.name), selection.names)).toContain('chapter_create')
})

it('loads an admitted requested tool, discards revoked names, and keeps the reader even when requested definitions fill the window', () => {
  const selection = chooseDeviceToolWindow({ ...work, tokenAllowance: 800, requested: ['web_read', 'revoked'] })
  expect(selection.names).toEqual(['web_read', 'execution_context_read'])
})

it('keeps complete visibility when the current task cannot use the reader', () => {
  const tools = work.tools.filter(tool => tool.name !== 'execution_context_read')
  const selection = chooseDeviceToolWindow({ ...work, tools })
  expect(selection.names).toEqual(tools.map(tool => tool.name))
  expect(describeDeviceToolWindow(selection.names, selection.names)).toBeUndefined()
})


it('keeps saving available on the first outline round and keeps all newly requested allowed tools', () => {
  const task = buildTaskSpec({ runId: 'plan', novelId: 'novel', prompt: '请写一份完整大纲并保存。' })
  task.scope.cloudToolWindowProtocol = 1
  const tools = ['execution_context_read', 'plan_read', 'plan_save', 'large_a', 'large_b'].map(name => ({
    type: 'function' as const, function: { name, description: name.startsWith('large') ? '描'.repeat(1900) : '定义',
      parameters: { type: 'object' } },
  }))
  const authority = tools.map(({ function: { name } }) => ({ name, permission: 'allow', alwaysConfirm: false }))
  const first = deviceToolWork(tools, authority, task)!
  expect(chooseDeviceToolWindow(first).names).toEqual(['execution_context_read', 'plan_read', 'plan_save'])
  const next = deviceToolWork(tools, authority, task, { current: ['large_a', 'large_b', 'revoked'], recent: [] })!
  expect(chooseDeviceToolWindow(next).names).toEqual(['execution_context_read', 'plan_read', 'plan_save', 'large_a', 'large_b'])
})
