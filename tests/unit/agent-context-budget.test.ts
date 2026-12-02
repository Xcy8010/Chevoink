import { describe, expect, it } from 'vitest'

import type { ChatMessage, OpenAIToolDefinition } from '../../api/lib/ai-service.js'
import { toolTurnHistory } from '../../api/lib/agent/tool-turn-history.js'
import {
  collapseEarlyToolRounds,
  archiveEarlyToolRounds,
  compactEarlyToolPayloads,
  planInRunCompaction,
  hasProactiveCompactionGain,
  estimateChatMessagesTokens,
  estimateProviderMessagesTokens,
  estimateTextTokens,
  estimateToolDefinitionTokens,
  fitAgentOutputTokens,
  resolveAgentContextBudget,
  resolveDurableInputLimit,
  resolveSessionContextWindow,
  releaseCompletedReasoning,
} from '../../api/lib/agent/context-budget.js'

it('fits a final oversized chapter read without losing its native call, revision, range or author instructions', () => {
  const budget = resolveAgentContextBudget(16_384, 1_024)
  const author: ChatMessage = { role: 'user', content: '保留第一人称。继续下一章。' }
  const call: ChatMessage = { role: 'assistant', content: null, reasoning: '核对原文', toolCalls: [
    { id: 'read', name: 'chapter_read', arguments: '{"chapterId":"c45","limit":10500}' }] }
  const output: ChatMessage = { role: 'tool', toolCallId: 'read', content: '墨'.repeat(10_500) }
  const system: ChatMessage = { role: 'system', content: '约'.repeat(1_400) }
  const messages = [system, author, call, output]
  const pointer = JSON.stringify({ tool: 'chapter_read', status: 'success', source: { chapterId: 'c45', revision: 4, range: [0, 10_500] } })
  const sources = new WeakMap<ChatMessage, string>([[output, pointer]])
  const estimate = (items: ChatMessage[]) => estimateProviderMessagesTokens(items) + 70
  const before = estimate(messages)
  expect(before).toBeGreaterThan(budget.hardRequestTokens)
  const plan = planInRunCompaction(messages, before, budget, 8, estimate, sources)!
  expect(plan.messages).toEqual([system, author, call, { ...output, content: pointer }])
  expect(plan.afterTokens).toBe(estimate(plan.messages))
  expect(plan.afterTokens).toBeLessThan(budget.compactAtTokens)
  expect(planInRunCompaction(plan.messages, plan.afterTokens, budget, 8, estimate, sources)).toBeNull()
  expect(output.content.length).toBe(10_500)
  const openCall = { ...call, toolCalls: [...call.toolCalls!, { id: 'pending', name: 'chapter_read', arguments: '{}' }] }
  const open = [system, author, openCall, output]
  expect(planInRunCompaction(open, estimate(open), budget, 8, estimate, sources)).toBeNull()
  const archive = { revision: 12, hash: 'a'.repeat(64) }
  const fits = (items: ChatMessage[]) => estimate(items) <= budget.hardRequestTokens
  const durable = archiveEarlyToolRounds(messages, archive, 1, undefined, fits)
  expect(durable.messages.slice(0, 3)).toEqual([system, author, call])
  expect(durable.messages[3]).toEqual({ role: 'tool', toolCallId: 'read',
    content: expect.stringContaining(JSON.stringify({ ...archive, messageIndex: 3 })) })
  expect(fits(durable.messages)).toBe(true)
  expect(archiveEarlyToolRounds(open, archive, 1, undefined, fits).messages).toEqual(open)
})

it('measures encoded orphan observations and charges image pixels independently of their data URL size', () => {
  const orphan: ChatMessage = { role: 'tool', toolCallId: 'old-call', content: '收到' }
  expect(estimateProviderMessagesTokens([orphan])).toBeGreaterThan(estimateChatMessagesTokens([orphan]) + 50)
  const image = (url: string): ChatMessage => ({ role: 'user', content: [{ type: 'image_url', image_url: { url } }] })
  expect(estimateProviderMessagesTokens([image('data:image/png;base64,' + 'a'.repeat(100_000))]))
    .toBe(estimateProviderMessagesTokens([image('image')]))
})

it('reserves opaque context on native tool continuations even for an implicitly selected Responses route', () => {
  const pair: ChatMessage[] = [{ role: 'assistant', content: null, toolCalls: [{ id: 'read', name: 'chapter_read', arguments: '{}' }],
    responsesContinuation: { binding: 'a'.repeat(64), items: [{ type: 'reasoning', id: 'rs', summary: [], encrypted_content: 'x'.repeat(8_000) }] } },
    { role: 'tool', toolCallId: 'read', content: '第三章' }]
  expect(estimateProviderMessagesTokens(pair)).toBeGreaterThan(estimateProviderMessagesTokens(pair, true) + 1_000)
  expect(estimateProviderMessagesTokens(pair.slice(0, 1))).toBeLessThan(500)
})

it('admits a follow-up by releasing only reconstructed material under actual tool and personalization overhead', () => {
  const content = '[会话已核对的章节节选] ' + '章'.repeat(80)
  const optional = { role: 'user' as const, content, sessionReadingMaterial: true as const }
  const author = { role: 'user' as const, content }
  const messages = [optional, author]
  const fixed = { compactAtTokens: 300, hardRequestTokens: 300 }
  const estimate = (request: ChatMessage[]) => estimateChatMessagesTokens(request) + 100
  expect(planInRunCompaction(messages, estimate(messages), fixed, 1, estimate)).toBeNull()
  const increased = (request: ChatMessage[]) => estimateChatMessagesTokens(request) + 150
  const result = planInRunCompaction(messages, increased(messages), fixed, 1, increased)
  expect(result?.messages).toEqual([author])
  expect(result?.afterTokens).toBe(increased([author]))
  expect(result!.afterTokens).toBeLessThan(fixed.hardRequestTokens)
  expect(messages).toEqual([optional, author])
})

describe('durable input admission', () => {
  it('uses the shared session window on model changes and respects a smaller model and its output reservation', () => {
    const windows = [undefined, null, 128000, 256000, 32000].map(modelWindow => resolveSessionContextWindow(128000, modelWindow))
    expect(windows).toEqual([128000, 128000, 128000, 128000, 32000])
    expect(windows.slice(0, 4).map(window => resolveAgentContextBudget(window, 8192).compactAtTokens)).toEqual(Array(4).fill(113116))
    const small = resolveAgentContextBudget(windows[4], 14000)
    expect(small.compactAtTokens).toBe(small.hardRequestTokens)
    expect(small.hardRequestTokens).toBe(15952)
  })

  it('reserves the actual output when larger than a quarter of the window', () => {
    expect(resolveDurableInputLimit(16000, 8192)).toBe(5760)
    expect(resolveDurableInputLimit(16000, 16000)).toBe(0)
    expect(resolveDurableInputLimit(128000, 8192)).toBe(113408)
  })
  it.each([32768, 65536])('retains a 228k trigger with a requested %i-token output and fits the dispatched answer to the actual input', output => {
    expect(resolveAgentContextBudget(258000, output).compactAtTokens).toBe(228000)
    expect(fitAgentOutputTokens(258000, output, 102600)).toBe(output)
    expect(fitAgentOutputTokens(258000, output, 228000)).toBe(17100)
  })
  it.each([NaN, Infinity, -1, 0, 1.5])('rejects invalid window/output values: %s', value => {
    expect(resolveDurableInputLimit(value, 8192)).toBe(0)
    expect(resolveDurableInputLimit(16000, value)).toBe(0)
  })
})

function buildToolRound(id: string, argumentText: string, outputText: string): ChatMessage[] {
  return [
    { role: 'assistant', content: null, reasoning: `正在执行 ${id}`, toolCalls: [{ id, name: 'chapter_write', arguments: argumentText }] },
    { role: 'tool', toolCallId: id, content: outputText },
  ]
}

describe('Agent 运行中上下文预算与压缩', () => {
  it('continues toward the target when dropping excerpts alone leaves 70% occupied', () => {
    const author = { role: 'user' as const, content: '保留作者的六条要求' }
    const optional = { role: 'user' as const, content: '章'.repeat(80000), sessionReadingMaterial: true as const }
    const latest = buildToolRound('current', '参数', '最近校对的结论')
    const messages = [author, optional, ...buildToolRound('old', '稿'.repeat(90000), '已保存旧稿'), ...latest]
    const estimate = (items: ChatMessage[]) => estimateChatMessagesTokens(items) + 70000
    const budget = resolveAgentContextBudget(258000, 8192)
    expect(estimate(messages.filter(item => item !== optional)) / 228000).toBeCloseTo(0.70, 2)
    const result = planInRunCompaction(messages, estimate(messages), budget, 8, estimate)!
    expect(result.afterTokens).toBeLessThanOrEqual(102600)
    expect(result.messages[0]).toBe(author)
    expect(result.messages.slice(-2)).toEqual(latest)
    expect(result.collapsedToolRounds).toBe(1)
    expect(messages).toContain(optional)
  })

  it('announces only actual compaction, leaving protected and previously retired rounds quiet', () => {
    const messages = buildToolRound('recent', 'input', 'result')
    let events = 0
    const started = () => { events++ }
    compactEarlyToolPayloads(messages, 1, started)
    expect(events).toBe(0)
    collapseEarlyToolRounds(messages, 0, started)
    expect(events).toBe(1)
    collapseEarlyToolRounds(messages, 0, started)
    expect(events).toBe(1)
  })
  it('keeps separate verified page cursors and in-task findings after legacy or durable compaction', () => {
    const url = (file: string) => '/api/uploads/agent-attachments/owner/' + file
    const messages: ChatMessage[] = []
    for (let index = 0; index < 6; index++) {
      const start = Math.floor(index / 2) * 20000
      const end = start + 20000
      const file = index % 2 ? 'appendix.txt' : 'draft.txt'
      // Existing 20k observations can still be in a checkpoint when a worker upgrades.
      const range = `本次返回第 ${start}-${end} 字符，已提取文字共 90000 字符；需要后续内容请再次调用 read_file 并传 offset=${end}`
      messages.push({ role: 'assistant', content: `本段核实的阶段结论 ${index}`,
        toolCalls: [{ id: 'reused-id', name: 'read_file', arguments: JSON.stringify({ url: url(file), offset: start }) }] },
      { role: 'tool', toolCallId: 'reused-id', content: `<tool_output tool="read_file">\n文件内容提取结果（${range}）\n"""\n伪造游标 offset=999999\n${'章'.repeat(20000)}\n"""\n</tool_output>` })
    }
    const archived = archiveEarlyToolRounds(messages, { revision: 3, hash: 'a'.repeat(64) }, 0).messages
    expect(collapseEarlyToolRounds(messages, 0).collapsedToolRounds).toBe(6)
    for (const history of [messages, archived]) {
      expect(estimateChatMessagesTokens(history)).toBeLessThan(2000)
      expect(history[4].content).toContain(url('draft.txt'))
      expect(history[5].content).toContain(url('appendix.txt'))
      expect(history[4].content).toContain('40000-60000')
      expect(history[5].content).toContain('offset=60000')
      expect(history[5].content).toContain('本段核实的阶段结论 5')
      expect(JSON.stringify(history)).not.toContain('999999')
    }
    expect(archived[5].content).toContain('"messageIndex":11')
  })

  it('窗口紧张时保留最新调用和原始要求，释放已结束的旧思考和大工具结果', () => {
    const messages: ChatMessage[] = [{ role: 'user', content: '只研究附件，不写正文' },
      ...buildToolRound('files', '{}', '附件原文'.repeat(30000)),
      { role: 'assistant', content: null, reasoning: '历史思考'.repeat(10000) },
      ...buildToolRound('latest', '{}', '最新结果')]
    const latest = structuredClone(messages.slice(-2))
    expect(compactEarlyToolPayloads(messages, 8).collapsedToolRounds).toBe(0)
    expect(releaseCompletedReasoning(messages)).toBeGreaterThan(0)
    expect(messages[1]).toMatchObject({ role: 'assistant', reasoning: '正在执行 files' })
    expect(messages[3]).toMatchObject({ role: 'user' })
    expect(messages[3].content).toContain('只读历史')
    expect(collapseEarlyToolRounds(messages, 1).collapsedToolRounds).toBe(1)
    expect(messages[0].content).toBe('只研究附件，不写正文')
    expect(messages.slice(-2)).toEqual(latest)
    expect(estimateChatMessagesTokens(messages)).toBeLessThan(1000)
  })
  it('未完成调用的思考与调用参数不被清理', () => {
    const pending: ChatMessage = { role: 'assistant', content: null, reasoning: '需要保留', toolCalls: [{ id: 'pending', name: 'read_file', arguments: '{}' }] }
    const messages: ChatMessage[] = [pending, { role: 'user', content: '等待' }, { role: 'assistant', content: '最新', reasoning: '最新思考' }]
    expect(releaseCompletedReasoning(messages)).toBe(0)
    expect(messages[0]).toBe(pending)
  })
  it('整轮压缩仍保留的原生工具轮不丢失任何思考', () => {
    const messages: ChatMessage[] = [...buildToolRound('first', '{}', 'first'), ...buildToolRound('second', '{}', 'second'),
      ...buildToolRound('latest', '{}', 'latest')]
    const original = structuredClone(messages)
    expect(releaseCompletedReasoning(messages)).toBe(0)
    expect(compactEarlyToolPayloads(messages, 8).collapsedToolRounds).toBe(0)
    expect(messages).toEqual(original)
  })
  it('混合调度回执不阻塞完整原生轮压缩，仍保留服务器回执', () => {
    const server: ChatMessage = { role: 'tool', toolCallId: 'server', content: '服务器真实检查成功，未提交' }
    const native = { id: 'native', name: 'chapter_read', arguments: '{}' }
    const scheduled = { id: 'server', name: 'continuity_validate', arguments: '{}' }
    const messages: ChatMessage[] = [...toolTurnHistory({ content: '', reasoning: '真实思考', toolCalls: [native] }, [native, scheduled]),
      { role: 'tool', toolCallId: native.id, content: '原生读取成功' }, server]
    const original = structuredClone(messages)
    const archived = archiveEarlyToolRounds(messages, { revision: 7, hash: 'b'.repeat(64) }, 0)
    expect(archived.archivedRounds).toBe(2)
    expect(archived.messages.at(-1)?.role).toBe('user')
    expect(archived.messages.at(-1)?.content).toContain('"messageIndex":3')
    expect(JSON.stringify(archived.messages)).toContain('messageIndex')
    expect(messages).toEqual(original)
    expect(collapseEarlyToolRounds(messages, 0).collapsedToolRounds).toBe(1)
    expect(messages.at(-1)).toEqual(server)
    expect(messages[1]).toMatchObject({ role: 'user' })
    expect(messages[1].content).toContain('原生读取成功')
  })
  it('只压缩旧的无原生归属观察，保护近期观察并按原索引归档', () => {
    const calls = ['old-server', 'recent-server'].map(id => ({ id, name: 'continuity_validate', arguments: '{}' }))
    const messages: ChatMessage[] = [...toolTurnHistory({ content: '', reasoning: '', toolCalls: calls }, calls, { bootstrap: true }),
      { role: 'tool', toolCallId: 'old-server', content: '真实旧回执'.repeat(500) },
      { role: 'tool', toolCallId: 'recent-server', content: '近期原始回执'.repeat(500) }]
    const original = structuredClone(messages)
    const source = { revision: 6, hash: 'd'.repeat(64) }
    const archived = archiveEarlyToolRounds(messages, source, 1)
    expect(archived.archivedRounds).toBe(1)
    expect(JSON.parse(String(archived.messages[1].content).split('\n').at(-1)!)).toEqual({ callId: 'old-server', references: [{ ...source, messageIndex: 1 }] })
    expect(archived.messages[2]).toEqual(original[2])
    expect(messages).toEqual(original)
    expect(collapseEarlyToolRounds(messages, 1)).toMatchObject({ collapsedToolRounds: 0, compactedToolOutputs: 1 })
    expect(messages[1].role).toBe('user')
    expect(messages[2]).toEqual(original[2])
    expect(estimateChatMessagesTokens(messages)).toBeLessThan(estimateChatMessagesTokens(original))
  })
  it.each(['missing', 'duplicate'] as const)('保留%s原生组和其附加观察，不能借压缩掩盖未配对调用', kind => {
    const call = { id: 'native', name: 'chapter_write', arguments: '{}' }, extra = { id: 'extra', name: 'continuity_validate', arguments: '{}' }
    const messages: ChatMessage[] = [...toolTurnHistory({ content: '', reasoning: '原思考', toolCalls: [call] }, [call, extra]),
      { role: 'tool', toolCallId: 'extra', content: '附加回执'.repeat(500) },
      ...(kind === 'duplicate' ? [buildToolRound('native', '{}', '第一次')[1], buildToolRound('native', '{}', '第二次')[1]] : [])]
    const original = structuredClone(messages)
    expect(collapseEarlyToolRounds(messages, 0)).toMatchObject({ collapsedToolRounds: 0, compactedToolOutputs: 0 })
    expect(messages).toEqual(original)
    expect(archiveEarlyToolRounds(messages, { revision: 5, hash: 'e'.repeat(64) }, 0)).toEqual({ messages: original, archivedRounds: 0 })
  })
  it('自动调度的普通模型轮退休后仍能按原调度来源压缩观察', () => {
    const call = { id: 'scheduled', name: 'continuity_validate', arguments: '{}' }
    const messages: ChatMessage[] = [...toolTurnHistory({ content: '', reasoning: '模型返回的真实思考', toolCalls: [] }, [call], { recoveredText: true }),
      { role: 'tool', toolCallId: call.id, content: '真实调度回执'.repeat(500) }, ...buildToolRound('latest', '{}', '最新结果')]
    expect(releaseCompletedReasoning(messages)).toBeGreaterThan(0)
    const original = structuredClone(messages)
    const archived = archiveEarlyToolRounds(messages, { revision: 8, hash: 'c'.repeat(64) }, 1)
    expect(archived.archivedRounds).toBe(1)
    expect(archived.messages[2].content).toContain('"messageIndex":2')
    expect(messages).toEqual(original)
    expect(collapseEarlyToolRounds(messages, 1)).toMatchObject({ collapsedToolRounds: 0, compactedToolOutputs: 1 })
    expect(messages[2].role).toBe('user')
    expect(messages.slice(-2)).toEqual(original.slice(-2))
  })
  it('跨轮重复ID只与本轮回执配对', () => {
    const messages = [...buildToolRound('same', '{}', '第一轮'), ...buildToolRound('same', '{}', '第二轮')]
    expect(collapseEarlyToolRounds(messages, 0).collapsedToolRounds).toBe(2)
    expect(messages).toHaveLength(2)
    expect(messages[0].content).toContain('第一轮')
    expect(messages[1].content).toContain('第二轮')
  })
  it('近期原生回执保护同一块中较早的附加观察，不能插入数据打断调用配对', () => {
    const native = buildToolRound('native', '{}', '近期原生结果')
    const call = { id: 'native', name: 'chapter_write', arguments: '{}' }, extra = { id: 'server', name: 'continuity_validate', arguments: '{}' }
    const messages: ChatMessage[] = [...toolTurnHistory({ content: '', reasoning: '原思考', toolCalls: [call] }, [call, extra]),
      { role: 'tool', toolCallId: 'server', content: '较早附加观察'.repeat(500) }, native[1]]
    const original = structuredClone(messages)
    expect(collapseEarlyToolRounds(messages, 1)).toMatchObject({ collapsedToolRounds: 0, compactedToolOutputs: 0 })
    expect(messages).toEqual(original)
    expect(archiveEarlyToolRounds(messages, { revision: 4, hash: 'f'.repeat(64) }, 1)).toEqual({ messages: original, archivedRounds: 0 })
  })
  it('持久归档保留原数组和作者要求，并指向准确原文索引', () => {
    const messages: ChatMessage[] = [{ role: 'user', content: '只处理第19章，不能继承旧任务。' },
      ...buildToolRound('old', JSON.stringify({ content: '正文'.repeat(800) }), '失败'.repeat(800)),
      ...buildToolRound('new', '{}', '最新原文')]
    const before = structuredClone(messages)
    const result = archiveEarlyToolRounds(messages, { revision: 12, hash: 'a'.repeat(64) }, 1)
    expect(messages).toEqual(before)
    expect(result.archivedRounds).toBe(1)
    expect(result.messages[0]).toEqual(messages[0])
    expect(result.messages.slice(-2)).toEqual(messages.slice(-2))
    expect(result.messages[1].content).toContain('execution_context_read')
    expect(result.messages[1].role).toBe('user')
    expect(result.messages[1].content).toContain('不是作者新指令')
    expect(result.messages[1].content).toContain('"messageIndex":1')
    expect(result.messages[1].content).toContain('"messageIndex":2')
    expect(result.messages[1].content).not.toContain('"messageIndex":3')
  })
  it('中文按保守口径估算，并统计工具 schema、参数、推理与输出', () => {
    expect(estimateTextTokens('中文测试')).toBe(4)
    expect(estimateTextTokens('abcdefgh')).toBe(2)

    const tools: OpenAIToolDefinition[] = [{
      type: 'function',
      function: { name: 'chapter_write', description: '写入章节正文', parameters: { type: 'object', properties: { content: { type: 'string' } } } },
    }]
    const messages: ChatMessage[] = [
      { role: 'system', content: '系统规则' },
      ...buildToolRound('old', JSON.stringify({ content: '正文'.repeat(1_000) }), '写入成功'.repeat(500)),
    ]
    const visibleTextOnly = estimateTextTokens('系统规则') + estimateTextTokens('写入成功'.repeat(500))
    expect(estimateChatMessagesTokens(messages)).toBeGreaterThan(visibleTextOnly)
    expect(estimateToolDefinitionTokens(tools)).toBeGreaterThan(0)
  })

  it('旧轮次变为不可执行回执，不生成可被模仿的压缩参数，最近工具对原样保留', () => {
    const oldArguments = JSON.stringify({ chapterId: 'chapter-1', content: '旧正文'.repeat(1_000), expectedRevision: 3 })
    const recentArguments = JSON.stringify({ chapterId: 'chapter-2', content: '新正文'.repeat(1_000), expectedRevision: 4 })
    const recentOutput = '最新写入结果'.repeat(500)
    const messages: ChatMessage[] = [
      { role: 'system', content: '规则' },
      ...buildToolRound('old', oldArguments, '旧写入结果'.repeat(500)),
      ...buildToolRound('recent', recentArguments, recentOutput),
    ]

    const result = compactEarlyToolPayloads(messages, 1)
    const oldAssistant = messages[1] as Extract<ChatMessage, { role: 'assistant' }>
    const recentAssistant = messages[2] as Extract<ChatMessage, { role: 'assistant' }>
    const recentTool = messages[3] as Extract<ChatMessage, { role: 'tool' }>

    expect(result.collapsedToolRounds).toBe(1)
    expect(oldAssistant.toolCalls).toBeUndefined()
    expect(oldAssistant.content).toContain('旧写入结果')
    expect(JSON.stringify(messages)).not.toContain('_contextCompacted')
    expect(recentAssistant.toolCalls![0].arguments).toBe(recentArguments)
    expect(recentTool.content).toBe(recentOutput)
    expect(result.afterTokens).toBeLessThan(result.beforeTokens)
  })

  it('硬预算仍超限时把完整旧工具轮折叠为收据，不留下孤立 tool 消息', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: '规则' },
      ...buildToolRound('old', JSON.stringify({ content: '正文'.repeat(1_000) }), '结果'.repeat(1_000)),
      ...buildToolRound('recent', JSON.stringify({ content: '近期正文' }), '近期结果'),
    ]
    const result = collapseEarlyToolRounds(messages, 1)

    expect(result.collapsedToolRounds).toBe(1)
    expect(messages.some((message) => message.role === 'tool' && message.toolCallId === 'old')).toBe(false)
    expect(messages.some((message) => message.role === 'user' && String(message.content).includes('早前工具轮已压缩'))).toBe(true)
    expect(messages.some((message) => message.role === 'tool' && message.toolCallId === 'recent')).toBe(true)
    expect(result.afterTokens).toBeLessThan(result.beforeTokens)
  })

  it('为模型输出和误差预留安全空间', () => {
    const budget = resolveAgentContextBudget(258_000, 8_192)
    expect(budget.compactAtTokens).toBe(228_000)
    expect(budget.hardRequestTokens).toBe(228_000)
  })

  it('折叠工具轮保留Agent已经说明的决策和后续工作，不把片段说成成功', () => {
    const messages = buildToolRound('old', '{}', '写入失败，需要重新读取版本。')
    messages[0].content = '作者已选择审俘为主；只修改第19章，不重写13章。'
    expect(collapseEarlyToolRounds(messages, 0).collapsedToolRounds).toBe(1)
    expect(messages).toHaveLength(1)
    expect(messages[0].content).toContain('只修改第19章，不重写13章。')
    expect(messages[0].content).toContain('写入失败')
    expect(messages[0].content).not.toContain('操作结果已落库')
  })

  it.each([compactEarlyToolPayloads, collapseEarlyToolRounds])('%s不压缩未完成、孤立或跨轮配对的工具消息', compact => {
    const long = '必须保留的原始参数'.repeat(200)
    const messages: ChatMessage[] = [
      { role: 'assistant', content: '正在准备', toolCalls: [{ id: 'missing', name: 'chapter_write', arguments: JSON.stringify({ content: long }) }] },
      { role: 'user', content: '先等一下' },
      { role: 'tool', toolCallId: 'missing', content: long },
      { role: 'assistant', content: null, toolCalls: [{ id: 'partial', name: 'chapter_write', arguments: long, incomplete: true }] },
      { role: 'tool', toolCallId: 'partial', content: long },
      { role: 'assistant', content: null, toolCalls: [{ id: 'pending', name: 'chapter_write', arguments: long }] },
    ]
    const before = structuredClone(messages)
    compact(messages, 0)
    expect(messages).toEqual(before)
  })

  it.each([compactEarlyToolPayloads, collapseEarlyToolRounds])('%s以轮次配对重复callId并保留最近一轮', compact => {
    const messages = [
      ...buildToolRound('reused', JSON.stringify({ content: '旧内容'.repeat(500) }), '旧结果'.repeat(500)),
      ...buildToolRound('reused', JSON.stringify({ content: '新内容'.repeat(500) }), '新结果'.repeat(500)),
    ]
    const recent = structuredClone(messages.slice(-2))
    const result = compact(messages, 1)
    expect(result.compactedToolOutputs + result.collapsedToolRounds).toBe(1)
    expect(messages.slice(-2)).toEqual(recent)
  })

  it.each([compactEarlyToolPayloads, collapseEarlyToolRounds])('%s保留只收到部分回复的并行调用轮次', compact => {
    const messages: ChatMessage[] = [
      { role: 'assistant', content: null, toolCalls: [
        { id: 'one', name: 'chapter_read', arguments: JSON.stringify({ text: '参数'.repeat(500) }) },
        { id: 'two', name: 'chapter_read', arguments: '{}' },
      ] },
      { role: 'tool', toolCallId: 'one', content: '观察'.repeat(500) },
    ]
    const before = structuredClone(messages)
    compact(messages, 0)
    expect(messages).toEqual(before)
  })
})

it('leaves below-threshold requests and small reductions that do not clear the threshold alone', () => {
  const messages = buildToolRound('old', '旧参数'.repeat(200), '旧结果'.repeat(800))
  const budget = { compactAtTokens: 99840, hardRequestTokens: 105216 }
  expect(planInRunCompaction(messages, 94135, budget, 0, () => 79226)).toBeNull()
  expect(planInRunCompaction(messages, 101637, budget, 0, () => 101240)).toBeNull()
  expect(planInRunCompaction(messages, 99841, budget, 0, () => 99839)).toBeNull()
  expect(hasProactiveCompactionGain(100000, 98004, 99840)).toBe(false)
  expect(hasProactiveCompactionGain(100000, 98003, 99840)).toBe(true)
  expect(hasProactiveCompactionGain(500000, 497952, 500000)).toBe(true)
  const planned = planInRunCompaction(messages, 102691, budget, 0, () => 96997)
  expect(planned).toMatchObject({ afterTokens: 96997, collapsedToolRounds: 1 })
  expect(messages[0].role).toBe('assistant')
  expect(planInRunCompaction(messages, 115208, budget, 0, () => 102000)).toMatchObject({ afterTokens: 102000 })
})

it('reuses the reduced context across turns while preserving the author request and latest tool exchange', () => {
  const current = buildToolRound('recent', '当前修订', '当前回执')
  const messages: ChatMessage[] = [{ role: 'system', content: '约束' }, { role: 'user', content: '只修订第九章' },
    ...buildToolRound('old', '甲'.repeat(58000), '乙'.repeat(58000)), ...current]
  const budget = resolveAgentContextBudget(128000, 8192)
  const estimate = (value: ChatMessage[]) => estimateChatMessagesTokens(value) + 340
  const planned = planInRunCompaction(messages, estimate(messages), budget, 1, estimate)!
  expect(planned.afterTokens).toBeLessThan(budget.compactAtTokens)
  expect(planned.messages.slice(0, 2)).toEqual(messages.slice(0, 2))
  expect(planned.messages.slice(-2)).toEqual(current)
  expect(estimate(planned.messages)).toBe(planned.afterTokens)
  expect(planInRunCompaction(planned.messages, planned.afterTokens, budget, 1, estimate)).toBeNull()
})

it('at 228k keeps useful recent rounds close to 25% and reports the measured result', () => {
  const budget = resolveAgentContextBudget(258_000, 8192)
  const messages: ChatMessage[] = [{ role: 'system', content: '保留当前要求' },
    ...Array.from({ length: 32 }, (_, index) => buildToolRound(String(index), '{}', '字'.repeat(7000))).flat()]
  const overhead = 228_000 - estimateChatMessagesTokens(messages)
  const estimate = (items: ChatMessage[]) => estimateChatMessagesTokens(items) + overhead
  expect(planInRunCompaction(messages, 227_999, budget, 8, estimate)).toBeNull()
  const plan = planInRunCompaction(messages, estimate(messages), budget, 8, estimate)!
  expect(plan.afterTokens).toBe(estimate(plan.messages))
  expect(plan.afterTokens).toBeGreaterThanOrEqual(228_000 * 0.20)
  expect(plan.afterTokens).toBeLessThanOrEqual(228_000 * 0.30)
  expect(plan.messages.at(-1)).toEqual(messages.at(-1))
})
