import { expect, it } from 'vitest'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { localDetailPlan, localPlanProgress } from '../../api/lib/agent/local-plan-progress.js'
import type { ChatMessage } from '../../api/lib/ai-service.js'

const prompt = '按全书大纲和上章结尾，写第二十二章细纲，保存到原大纲下。只写细纲，不改正文。'
const task = buildTaskSpec({ runId: 'r', novelId: 'n', prompt, authorWritingProtocol: 2 })
const tools = ['plan_read', 'chapter_read', 'plan_save'].map(name => ({ function: { name } }))
const user: ChatMessage = { role: 'user', content: prompt }
function read(name: string): ChatMessage[] {
  return [{ role: 'assistant', content: '核对资料', toolCalls: [{ id: name, name, arguments: '{}' }] },
    { role: 'tool', content: '资料', verifiedRead: true, toolCallId: name }]
}

it('limits progress examples to local Qwen detail plans with explicit save intent', () => {
  expect(localDetailPlan(task, 'local-openai', 'local-qwen3')).toBe(true)
  expect(localDetailPlan(task, 'openai', 'Qwen3')).toBe(false)
  expect(localDetailPlan(task, 'local-ollama', 'another')).toBe(false)
  for (const extra of ['不用汇报', '不要保存', '先问我', '只给细纲', '不要调用工具']) {
    expect(localDetailPlan({ ...task, goals: [prompt + extra] }, 'local-lmstudio', 'Qwen3')).toBe(false)
  }
})

it('uses ordered verified receipts without mutating the transcript or repeating after save', () => {
  const named: ChatMessage = { role: 'user', content: prompt + '用 plan_read 核实。' }
  expect(localPlanProgress([named], tools)?.content).toContain('先写一句')
  expect(localPlanProgress([named], [])).toBeUndefined()
  const plan = [user, ...read('plan_read')]
  const chapter = [...plan, ...read('chapter_read')]
  expect(localPlanProgress(plan, tools)?.content).toContain('chapter_read')
  for (const content of ['计划文件夹目前是空的，还没有任何计划。', '[尚有后文；使用plan_read、同一planId和后续位置]']) {
    const empty: ChatMessage = { role: 'tool', content, toolCallId: 'plan_read', verifiedRead: true }
    expect(localPlanProgress([...plan.slice(0, 2), empty], tools)?.content).toContain('资料未读全')
  }
  expect(localPlanProgress(chapter, tools)?.content).toContain('plan_save')
  expect(chapter).toHaveLength(5)
  expect(localPlanProgress(plan, tools.slice(2))).toBeUndefined()
  expect(localPlanProgress(chapter, tools.slice(0, 2))).toBeUndefined()
  for (const history of [[user], [user, ...read('chapter_read')], [...chapter, ...read('plan_read')],
    [...chapter, ...read('plan_save')], [...chapter, user], [...plan, ...read('plan_read')]]) {
    expect(localPlanProgress(history, tools)).toBeUndefined()
  }
  for (const patch of [{ verifiedRead: false }, { toolCallId: 'unrelated' }, { argumentRejected: true as const }]) {
    expect(localPlanProgress([...plan.slice(0, 2), { role: 'tool', content: '', toolCallId: 'plan_read', verifiedRead: true, ...patch }], tools)).toBeUndefined()
  }
})

it.each(['', '（本章暂无正文）', '后续还有内容，可继续用 offset 分段读取', '{"archivedToolOutput":true}'])('never directs saving from incomplete input %s', content => {
  const messages = [user, ...read('plan_read'), ...read('chapter_read')]
  messages[messages.length - 1] = { role: 'tool', toolCallId: 'chapter_read', content, verifiedRead: true }
  const hint = localPlanProgress(messages, tools)
  expect(hint?.content).toContain('资料未读全')
  expect(hint?.content).not.toContain('plan_save')
})
