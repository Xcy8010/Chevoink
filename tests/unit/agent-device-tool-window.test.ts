import { expect, it } from 'vitest'
import { applyDeviceModelToolWindow, deviceToolWork, draftDeliveryTarget } from '../../api/lib/agent/runtime-device-tool-window.js'
import { getToolByName, toOpenAITools } from '../../api/lib/agent/tools/registry.js'
import { deviceExecutionContextReadTool } from '../../api/lib/agent/tools/task-context-tools.js'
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

it.each(['device', 'cloud'] as const)('keeps the full chapter cycle loaded without eight catalog detours on %s', placement => {
  const task = buildTaskSpec({ runId: 'chapter', novelId: 'novel', prompt: '接着写下一章并保存。' })
  task.scope[placement === 'device' ? 'deviceToolWindowProtocol' : 'cloudToolWindowProtocol'] = 1
  const names = ['novel_get_context', 'chapter_read', 'memory_search', 'plan_read', 'skill_load', 'chapter_create',
    'chapter_write', 'chapter_append', 'memory_save', 'chapter_review_batch', 'continuity_validate', 'quality_analyze', 'chapter_edit_range']
  const tools = toOpenAITools([deviceExecutionContextReadTool, ...names.map(name => getToolByName(name)!)], task.scope)
  const grants = tools.map(({ function: { name } }) => ({ name, permission: 'allow', alwaysConfirm: false }))
  const pick = (current: string[], recent: string[], size = 128000) => {
    const work = deviceToolWork(tools, grants, task, { current, recent }, size)!
    const selected = chooseDeviceToolWindow(work)
    return applyDeviceModelToolWindow(tools, placement === 'device' ? selected : undefined, work).tools.map(t => t.function.name)
  }
  const first = pick([], [])
  expect(first).toEqual(['execution_context_read', ...names])
  if (placement === 'cloud') {
    const studio = { ...task, scope: { ...task.scope, cloudToolWindowProtocol: undefined, serverToolWindowProtocol: 1 as const } }
    const afterSave = deviceToolWork(tools, grants, studio, { current: [], recent: [] }, 128000, 'revision')!
    expect(chooseDeviceToolWindow(afterSave).names).toEqual(first)
    const retry = deviceToolWork(tools, grants, task, { current: [], recent: [] }, 128000, 'firstRetry')!
    expect(chooseDeviceToolWindow(retry).names).toEqual(['execution_context_read', 'chapter_read', 'chapter_write'])
    const revise = (current: string[]) => chooseDeviceToolWindow(deviceToolWork(tools, grants, task, { current, recent: [] }, 128000, 'revision')!).names
    expect(revise([])).toContain('chapter_edit_range')
    expect(revise([])).not.toContain('chapter_write')
    expect(revise(['chapter_write'])).toContain('chapter_write')
    // The opening uses the ordinary native tool catalog in the same request.
    expect(first).toEqual(expect.arrayContaining(['chapter_write', 'chapter_read', 'skill_load', 'quality_analyze', 'execution_context_read']))
    const recovery = deviceToolWork(tools, grants, task, { current: ['plan_read'], recent: ['skill_load', 'memory_save', 'revoked'] }, 128000, 'recovery')!
    const selected = chooseDeviceToolWindow(recovery).names
    expect(selected).not.toContain('revoked')
    expect(selected).toEqual(expect.arrayContaining(['plan_read', 'skill_load', 'memory_save', 'execution_context_read', 'chapter_read', 'chapter_write',
      'chapter_edit_range', 'quality_analyze', 'continuity_validate']))
    expect(selected.length).toBeLessThan(first.length)
  }
  for (const current of [names.slice(0, 12), ['skill_load'], ['continuity_validate', 'quality_analyze'], ['chapter_edit_range'],
    ['chapter_read', 'memory_search'], ['memory_save', 'memory_search'], ['memory_search'], ['memory_save']]) {
    expect(pick(current, [...current].reverse())).toEqual(first)
  }
  expect(pick([], [], 16000)).toEqual(pick([], [], 0))
  expect(pick([], [], 16000).length).toBeLessThan(first.length)
})

it.each(['device', 'cloud'] as const)('keeps a stable manuscript catalog and real batch reviews visible on %s', placement => {
  const task = buildTaskSpec({ runId: 'draft', novelId: 'novel', prompt: '请续写下面三章，核实前后情节。' })
  task.scope[placement === 'device' ? 'deviceToolWindowProtocol' : 'cloudToolWindowProtocol'] = 1
  const names = ['chapter_read', 'chapter_write', 'chapter_review_batch', 'quality_analyze', 'chapter_create', 'chapter_append',
    'volume_list', 'continuity_validate', 'skill_load', 'memory_search', 'chapter_edit_range']
  const definitions = toOpenAITools([deviceExecutionContextReadTool, ...names.map(name => getToolByName(name)!)], task.scope)
  const grants = definitions.map(({ function: { name } }) => ({ name, permission: 'allow', alwaysConfirm: false }))
  const work = (recent: string[], current: string[] = [], tools = definitions) => deviceToolWork(tools, grants, task, { current, recent })!
  const first = work([])
  const initial = chooseDeviceToolWindow(first).names
  expect(applyDeviceModelToolWindow(definitions, undefined, first).note).toContain('资料够用就直接回答，不擅自写入')
  expect(initial).toEqual(expect.arrayContaining(['chapter_review_batch', 'chapter_read', 'chapter_write', 'chapter_create']))
  expect(first.tools.filter(tool => initial.includes(tool.name)).reduce((sum, tool) => sum + tool.estimatedTokens, 0))
    .toBeLessThanOrEqual(first.tokenAllowance)
  const forward = work(names.slice().filter(name => name !== 'chapter_review_batch'))
  const reverse = work(names.slice().reverse().filter(name => name !== 'chapter_review_batch'))
  const picked = chooseDeviceToolWindow(forward)
  expect(picked).toEqual(chooseDeviceToolWindow(reverse))
  expect(picked.names).toEqual(expect.arrayContaining(['chapter_write', 'chapter_review_batch', 'chapter_read']))
  expect(applyDeviceModelToolWindow(definitions, placement === 'device' ? picked : undefined, reverse).tools
    .map(tool => tool.function.name)).toEqual(picked.names)
  expect(chooseDeviceToolWindow(work(names, ['chapter_edit_range', 'chapter_create'])).names)
    .toEqual(expect.arrayContaining(['chapter_edit_range', 'chapter_create']))
  expect(chooseDeviceToolWindow(work(names, [], definitions.filter(tool => tool.function.name !== 'chapter_review_batch'))).names)
    .not.toContain('chapter_review_batch')
})

it.each(['device', 'cloud'] as const)('uses the existing author parser to present writing from an outline on %s without changing scope', placement => {
  const prompt = '请按大纲继续写第31到35章，写完按要求批量复查，不要修改旧章。'
  const task = buildTaskSpec({ runId: 'outline-reference', novelId: 'novel', prompt })
  task.scope[placement === 'device' ? 'deviceToolWindowProtocol' : 'cloudToolWindowProtocol'] = 1
  const original = structuredClone(task)
  expect(task.intent).toBe('plan')
  expect(draftDeliveryTarget(task)).toBe('chapter')
  const names = ['chapter_read', 'chapter_write', 'chapter_review_batch', 'chapter_create', 'plan_read', 'plan_save', 'memory_search', 'todo_write']
  const tools = toOpenAITools([deviceExecutionContextReadTool, ...names.map(name => getToolByName(name)!)], task.scope)
  const grants = tools.map(({ function: { name } }) => ({ name, permission: 'allow', alwaysConfirm: false }))
  const first = deviceToolWork(tools, grants, task)!
  const window = chooseDeviceToolWindow(first)
  expect(window.names).toEqual(expect.arrayContaining(['chapter_read', 'chapter_write', 'chapter_review_batch', 'chapter_create']))
  expect(chooseDeviceToolWindow(deviceToolWork(tools, grants, task, { current: [], recent: ['volume_list', 'memory_search', 'plan_read'] })!)).toEqual(window)
  expect(chooseDeviceToolWindow(deviceToolWork(tools, grants, task, { current: ['plan_read'], recent: [] })!).names).toContain('plan_read')
  expect(deviceToolWork(tools, grants.map(grant => ({ ...grant, permission: 'deny' })), task)).toBeNull()
  expect(task).toEqual(original)
  expect(draftDeliveryTarget(buildTaskSpec({ runId: 'new', novelId: 'novel', prompt, authorWritingProtocol: 2 }))).toBe('chapter')
  for (const goal of ['先写计划，不要写正文', '为第31章写大纲', '写第30章的大纲']) {
    expect(draftDeliveryTarget(buildTaskSpec({ runId: 'outline', novelId: 'novel', prompt: goal }))).toBe('outline')
  }
  // A legacy full-book proposal may still require approval. It must not gain
  // writing tools via the parser for a new task.
  const fullBook = prompt.replace('第31到35章', '全书第31至35章')
  const proposal = buildTaskSpec({ runId: 'old', novelId: 'novel', prompt: fullBook })
  expect(proposal.writingPacing).toBe('proposal_only')
  expect(draftDeliveryTarget(proposal)).toBe('outline')
  expect(draftDeliveryTarget(buildTaskSpec({ runId: 'new', novelId: 'novel', prompt: fullBook, authorWritingProtocol: 2 }))).toBe('chapter')
  expect(draftDeliveryTarget({ ...task, writingPacing: 'conversation_only' })).toBe('outline')
})

it.each([undefined, 2] as const)('keeps an advisory turn free of automatic chapter requests (protocol %s)', authorWritingProtocol => {
  const task = buildTaskSpec({ runId: 'hello', novelId: 'novel', prompt: '你好', authorWritingProtocol })
  task.scope.deviceToolWindowProtocol = 1
  const names = ['chapter_read', 'chapter_write', 'chapter_review_batch', 'chapter_create', 'structure_outline', 'volume_list', 'plan_save', 'memory_search']
  const tools = toOpenAITools([deviceExecutionContextReadTool, ...names.map(name => getToolByName(name)!)], task.scope)
  const grants = tools.map(({ function: { name } }) => ({ name, permission: 'allow', alwaysConfirm: false }))
  const actual = deviceToolWork(tools, grants, task, { current: ['structure_outline'], recent: ['volume_list'] })!
  expect(actual.focus).toBe('general')
  expect(actual.requested).toEqual(['structure_outline', 'volume_list'])
  expect(chooseDeviceToolWindow(actual).names).toEqual(expect.arrayContaining(actual.requested))
})

it('keeps requested writing definitions stable on an older large task without forcing delivery or adding unavailable tools', () => {
  const task = buildTaskSpec({ runId: 'old', novelId: 'novel', prompt: '你好', authorWritingProtocol: 2 })
  task.intent = 'write'
  task.writingPacing = 'conversation_only'
  task.scope.cloudToolWindowProtocol = 1
  const names = ['novel_get_context', 'chapter_read', 'memory_search', 'plan_read', 'skill_load', 'chapter_create',
    'chapter_write', 'chapter_append', 'memory_save', 'chapter_review_batch', 'continuity_validate', 'quality_analyze', 'chapter_edit_range']
  const tools = toOpenAITools([deviceExecutionContextReadTool, ...names.map(name => getToolByName(name)!)], task.scope)
  const grants = tools.map(({ function: { name } }) => ({ name, permission: 'allow', alwaysConfirm: false }))
  const pick = (current: string[], recent: string[], size = 258000) =>
    deviceToolWork(tools, grants, task, { current, recent }, size)!
  const original = structuredClone(task)
  expect(pick([], []).focus).toBe('general')
  expect(pick(['chapter_delete'], []).focus).toBe('general')
  expect(pick(['chapter_write'], [], 16000).tokenAllowance).toBe(2400)
  const active = chooseDeviceToolWindow(pick(['chapter_write'], []))
  expect(active.names).toEqual(['execution_context_read', ...names])
  for (const request of ['memory_save', 'chapter_review_batch', 'chapter_create', 'quality_analyze']) {
    expect(chooseDeviceToolWindow(pick([request], ['chapter_write', 'revoked']))).toEqual(active)
  }
  expect(task).toEqual(original)
})

it.each(['device', 'cloud'] as const)('exposes a requested review within the original %s tool budget', placement => {
  const names = ['novel_get_context', 'chapter_read', 'memory_search', 'skill_load', 'plan_read', 'chapter_write',
    'chapter_create', 'chapter_review_batch', 'creative_critique', 'quality_analyze', 'continuity_validate']
  function pick(prompt: string, excluded?: string) {
    const task = buildTaskSpec({runId:'review', novelId:'novel', prompt})
    task.scope[placement === 'device' ? 'deviceToolWindowProtocol' : 'cloudToolWindowProtocol'] = 1
    const tools = toOpenAITools([deviceExecutionContextReadTool, ...names.filter(n => n !== excluded).map(name => getToolByName(name)!)], task.scope)
    const grants = tools.map(({ function: { name } }) => ({ name, permission:'allow', alwaysConfirm:false }))
    const work = deviceToolWork(tools, grants, task, undefined, 32768)!
    const selection = chooseDeviceToolWindow(work)
    expect(work.tokenAllowance).toBe(2400)
    expect(work.tools.filter(t => selection.names.includes(t.name)).reduce((sum,t) => sum + t.estimatedTokens, 0)).toBeLessThanOrEqual(work.tokenAllowance)
    return selection.names
  }
  const prompt = '检查本章人类感和 AI 味，只检查，不修改正文。'
  expect(pick(prompt)).toEqual(expect.arrayContaining(['quality_analyze','chapter_read']))
  expect(pick('检查正文，不要跳过人类感检查。')).toContain('quality_analyze')
  expect(pick(prompt, 'quality_analyze')).not.toContain('quality_analyze')
  expect(pick('检查本章衔接，跳过人类感检查。')).toContain('continuity_validate')
  expect(pick('检查本章衔接，跳过人类感检查。')).not.toContain('quality_analyze')
  expect(pick('检查本章台词“请检查人类感”里的错字。')).not.toContain('quality_analyze')
  expect(pick('写下一章并保存，检查人类感。')).toEqual(expect.arrayContaining(['chapter_read','chapter_write','quality_analyze']))
})

it.each(['帮我学习附件的文风。', '帮我学习附件的文风，可以吗？', '翻译“学习这篇的文风”', '翻译“创建并安装一个写作技能”'])(
  'keeps discovery and ordinary tools available for %s', prompt => {
    const task = buildTaskSpec({ runId: 'r', novelId: 'n', prompt })
    task.scope.cloudToolWindowProtocol = 1
    const tools = toOpenAITools([deviceExecutionContextReadTool, ...['style_learn', 'style_create', 'style_apply', 'skill_install_writing', 'chapter_read',
      'memory_save', 'chapter_write', 'novel_update_meta'].map(name => getToolByName(name)!)], task.scope)
    const grants = tools.map(({ function: { name } }) => ({ name, permission: 'allow', alwaysConfirm: false }))
    const work = deviceToolWork(tools, grants, task, { current: [], recent: [] }, 16000)
    const view = applyDeviceModelToolWindow(tools, undefined, work)
    const visible = view.tools.map(t => t.function.name)
    expect(visible).toContain('execution_context_read')
    expect(visible).toContain('chapter_read')
    for (const name of ['style_learn', 'style_create', 'style_apply', 'skill_install_writing', 'novel_update_meta']) {
      if (!visible.includes(name)) expect(view.note).toContain(name)
    }
    expect(view.note).toContain('toolNames')
    expect(view.note).toContain('文笔')
  })
