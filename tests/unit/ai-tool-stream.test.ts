import { agentWork, taskOutputLimit, taskTurnBudget } from '../../api/lib/agent/task-output-policy.js'
import { withAuthorUpdates } from './legacy-update-fixture.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SseDataDecoder } from '../../api/lib/ai-sse.js'
import { collapseEarlyToolRounds, releaseCompletedReasoning } from '../../api/lib/agent/context-budget.js'
import { toolTurnHistory } from '../../api/lib/agent/tool-turn-history.js'
import { addNextPromptInstruction, modelNextPrompt, modelNovelSetupNextPrompt, splitNextPrompt } from '../../api/lib/agent/next-prompt.js'
import type { ChatMessage } from '../../api/lib/ai-service.js'
import { env } from '../../api/config/env.js'
import { AGENT_CONTENT_POLICY, AGENT_PROVIDER_REFUSAL_MESSAGE } from '../../api/lib/generative-content-policy.js'
vi.mock('../../api/lib/credits.js', () => ({ assertCreditAccess: vi.fn(), reserveTokenCredits: vi.fn(), consumeTokenCredits: vi.fn(async () => ({ chargedMilli: 0 })) }))
vi.mock('../../api/lib/agent/personalization.js', () => ({ getPersonalizationMemoryEpoch: vi.fn(async () => 2) }))
vi.mock('../../api/lib/app-releases.js', () => ({ hasAgentPersonalizationCapability: vi.fn(async () => false) }))
vi.mock('../../api/lib/prisma.js', () => ({ DataAccessError: class extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message) } }, prisma: { aiModelConfig: { findFirst: async () => null }, user: { findUnique: async () => ({ bannedAt: null, accountRestrictions: [] }) }, aiUsageLog: { create: vi.fn(async () => ({ id: 'usage' })), findUnique: vi.fn(async () => null), update: vi.fn(async () => ({ id: 'usage' })), updateMany: vi.fn(async () => ({ count: 1 })) }, agentGoalUsage: { findUnique: vi.fn(async () => null) },
  agentGoalExecution: { findUnique: vi.fn(async () => null) } } }))
vi.mock('../../api/lib/billing/resolve-token-price.js', async original => ({ ...await original<object>(),
  resolveTokenPrice: async () => ({ version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 }) }))
import { buildProviderToolChoice, chatWithTools, generateTextCompletion } from '../../api/lib/ai-service.js'
import * as localTransport from '../../api/lib/local-model-transport.js'
import { buildProviderCompatibilitySnapshot, type ProviderCompatibilityRoute } from '../../api/lib/agent/provider-compatibility.js'
import { toOpenAIParameters, toOpenAIToolPresentation } from '../../api/lib/agent/tool-schema.js'
import { chapterCreateTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { novelImportTool } from '../../api/lib/agent/tools/import-tools.js'
import { prisma } from '../../api/lib/prisma.js'

afterEach(() => vi.unstubAllGlobals())
const delta = (args: string, first = false) => ({ choices: [{ delta: { tool_calls: [{ index: 0, ...(first ? { id: 'call', function: { name: 'scene_task_build', arguments: args } } : { function: { arguments: args } }) }] } }] })
const ending = (reason: string) => ({ choices: [{ finish_reason: reason, delta: {} }] })
function stream(text: string) {
  const bytes = new TextEncoder().encode(text)
  // One byte per chunk exercises split CRLF, delimiters and multi-byte Chinese characters.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(new Uint8Array([byte]))
    controller.close()
  } }))))
}
const invoke = () => chatWithTools({ messages: [], tools: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })

const markerForUpdate = '[[CHEVOINK_NEXT_PROMPT_91a5ed28]]'
it.each(['', '我先看一眼闸口的水痕。', '船过了闸，我再核对掌柜的说法。'])('streams only the native public reply before the call [%s]', async content => {
  const call = { tool_calls: [{ index: 0, id: 'read', function: { name: 'chapter_read', arguments: '{"limit":50}' } }] }
  const chunks = [{ reasoning_content: 'private' }, { content }, call]
  stream([...chunks.map(delta => ({ choices: [{ delta }] })), ending('tool_calls')]
    .map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n')
  const events: string[] = []
  const result = await chatWithTools({
    messages: [], providerApiKey: 'test-key', streamAuthorText: true,
    tools: [{ type: 'function', function: { name: 'chapter_read', description: '', parameters: { properties: {} } } }],
    usageLog: { userId: 'test', action: 'test' },
    onChunk(chunk) {
      if (chunk.type === 'text-delta') events.push(chunk.delta)
      if (chunk.type === 'tool-call-start') events.push('call')
    },
  })
  expect(events).toEqual(content ? [content, 'call'] : ['call'])
  expect(result.content).toBe(content)
  expect(vi.mocked(fetch).mock.calls[0][1]?.body).not.toContain('authorUpdate')
})

const updateCall = (index: number, authorUpdate: string) => ({ tool_calls: [{
  index, id: 'call-' + index, function: { name: 'chapter_read', arguments: JSON.stringify({ authorUpdate, limit: 50 }) },
}] })
it.each([
  { chunks: [updateCall(0, '先查水痕。'), { content: '另一路内容。' }], expected: '先查水痕。' },
  { chunks: [{ content: '先查水痕。' }, updateCall(0, '另一路内容。')], expected: '先查水痕。' },
  { chunks: [updateCall(1, '后续。'), updateCall(0, '先查水痕。')], expected: '先查水痕。' },
  { chunks: [updateCall(0, '先查水痕。\n' + markerForUpdate + '仅供预测')], expected: '先查水痕。' },
  { chunks: [{ content: '<activity-title>看船</activity-title>' }, updateCall(0, '先查水痕。')],
    expected: '<activity-title>看船</activity-title>\n先查水痕。' },
  { chunks: [updateCall(0, '')], expected: '' },
])('keeps the public text identical from preview to final in tool turn %#', async ({ chunks, expected }) => {
  stream([...chunks.map(delta => ({ choices: [{ delta }] })), ending('tool_calls')]
    .map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n')
  let seen = ''
  const result = await chatWithTools({
    messages: [], providerApiKey: 'test-key', nextPromptMarker: markerForUpdate,
    tools: withAuthorUpdates([{ type: 'function', function: { name: 'chapter_read', description: '', parameters: { properties: {} } } }]),
    usageLog: { userId: 'test', action: 'test' },
    onChunk(chunk) { if (chunk.type === 'text-delta') seen += chunk.delta },
  })
  expect(seen).toBe(expected)
  expect(result.content).toBe(expected)
  expect(result.toolCalls.map(call => JSON.parse(call.arguments))).toEqual(result.toolCalls.map(() => ({ limit: 50 })))
})

it.each(['stop','length'] as const)('keeps local dialogue arguments out of chat and requires complete output (%s)', async reason=>{
  const content = JSON.stringify({title:'归途',turns:[{lines:['走吗？','等一下。'],beat:'风停了。'}]})
  stream('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:reason}]})+'\n\ndata: [DONE]\n\n')
  const onChunk = vi.fn()
  const result = await chatWithTools({messages:[{role:'user',content:'写下一章'}],tools:[{type:'function',function:{
    name:'chapter_create',description:'写章节',parameters:{type:'object',properties:{turns:{type:'array'}}}
  }}],providerBaseUrl:'http://127.0.0.1:18161/v1',providerApiKey:'test',model:'qwen',toolChoice:'required',localDialogueDraft:true,
  usageLog:{userId:'test',action:'test'},onChunk})
  expect(onChunk).not.toHaveBeenCalledWith(expect.objectContaining({type:'text-delta'}))
  expect(result.toolCalls).toHaveLength(reason==='stop'?1:0)
  expect(result.content).toBe('')
  if (reason==='stop') expect(result.toolCalls[0]).toMatchObject({name:'chapter_create',arguments:content})
})

it('reports a real HTTP 503 distinctly for a legacy main model turn', async () => {
  const fetcher = vi.fn(async () => Response.json({ error: { message: 'synthetic provider rejection' } }, { status: 503 }))
  vi.stubGlobal('fetch', fetcher)
  await expect(chatWithTools({ messages: [{ role: 'user', content: '合成任务' }], tools: [], providerApiKey: 'fake-test-key',
    usageLog: { userId: 'test', agentRunId: 'synthetic-run', targetType: 'agentRun', targetId: 'synthetic-run', action: 'agentLoopTurn' } }))
    .rejects.toMatchObject({ code: 'AI_PROVIDER_SERVICE_UNAVAILABLE', message: '模型供应商服务出现故障或临时维护，请稍后重试' })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(prisma.aiUsageLog.updateMany).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ billingStatus: 'pending_usage', usageSource: 'unknown' }),
  }))
})

it.each([
  ['native', ['low', 'high'], true, 'high'],
  ['native', ['medium', 'high'], true, 'high'],
  ['native', ['high'], true, 'high'],
  ['omit', ['low', 'high'], true, undefined],
  ['native', ['low', 'high'], false, 'high'],
] as const)('uses supported reasoning for a brief reply without changing the selected model (%s, %j, %s)', async (mode, levels, brief, effort) => {
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
    'data: {"choices":[{"delta":{"content":"正文已保存。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\ndata: [DONE]\n\n'))
  vi.stubGlobal('fetch', fetcher)
  await expect(chatWithTools({ messages: [{ role: 'user', content: '正文保存了吗？' }], tools: [],
    ...(brief ? { briefAuthorReply: true as const } : {}),
    model: 'selected-model', provider: 'custom', providerBaseUrl: 'https://model.example/v1',
    providerApiKey: 'fixture', reasoningParameterMode: mode, reasoningEffort: 'high', reasoningEfforts: [...levels],
    usageLog: { userId: 'test', action: 'agentLoopTurn', modelTier: 'custom' } })).resolves.toMatchObject({ content: '正文已保存。' })
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://model.example/v1/chat/completions', expect.anything())
  const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
  expect(body.model).toBe('selected-model')
  expect(body.reasoning_effort).toBe(effort)
  expect(body).not.toHaveProperty('tools')
  if (mode === 'omit') expect(body).not.toHaveProperty('thinking')
})

it.each(['native', 'omit'] as const)('keeps the configured thinking policy on the built-in DeepSeek gateway for brief replies (%s)', async mode => {
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
    'data: {"choices":[{"delta":{"content":"已保存。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'))
  vi.stubGlobal('fetch', fetcher)
  await chatWithTools({ messages: [], tools: [], briefAuthorReply: true, model: 'deepseek-flash', provider: 'custom',
    providerBaseUrl: 'https://yunshu.chevolink.com/v1', providerApiKey: 'fixture', reasoningParameterMode: mode,
    thinkingEnabled: mode === 'native' ? true : undefined, reasoningEffort: 'high', reasoningEfforts: ['high'],
    usageLog: { userId: 'test', action: 'agentLoopTurn', modelTier: 'custom' } })
  const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
  if (mode === 'native') expect(body.thinking).toEqual({ type: 'enabled' })
  else expect(body).not.toHaveProperty('thinking')
})

it('sends the supplemental instruction exactly once to the retained Responses route without tools or retry', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('rate limited', {status: 429}))
  vi.stubGlobal('fetch', fetcher)
  await expect(chatWithTools({messages: [{role: 'system', content: '合成指令'}, {role: 'user', content: '合成输入'}],
    singlePhysicalRequest: true, tools: [], toolCallingProtocol: 'responses', providerApiKey: 'fake-test-key',
    model: 'synthetic', provider: 'custom', providerBaseUrl: 'https://example.test/v1',
    operationPrice: {version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000},
    usageLog: {userId: 'test', action: 'agentNextPromptSupplement', modelTier: 'speed'}})).rejects.toThrow()
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://example.test/v1/responses', expect.objectContaining({method: 'POST', redirect: 'error'}))
  const body = JSON.parse(fetcher.mock.calls[0][1].body)
  expect(body).toMatchObject({model: 'synthetic', store: false})
  expect(body).not.toHaveProperty('tools')
})

it('keeps reported usage and prevents content or tools from a filtered Chat turn from being delivered', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response([
    { choices: [{ delta: { content: 'Partial answer', reasoning_content: 'Partial reasoning' } }] },
    delta('{}', true),
    ending('content_filter'),
    { choices: [], usage: { prompt_tokens: 32, completion_tokens: 7, total_tokens: 39 } },
  ].map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('')))
  vi.stubGlobal('fetch', fetch)
  const result = await chatWithTools({ messages: [{ role: 'system', content: AGENT_CONTENT_POLICY }],
    tools: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
  expect(result).toMatchObject({ content: AGENT_PROVIDER_REFUSAL_MESSAGE, reasoning: '', toolCalls: [], finishReason: 'stop',
    usage: { promptTokens: 32, completionTokens: 7, totalTokens: 39 } })
  expect(fetch).toHaveBeenCalledOnce()
})

it.each(['incomplete', 'refusal'] as const)('normalizes a Responses %s without delivering provider text or pending tools', async scenario => {
  const output = [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'Raw provider explanation' }] }]
  const usage = { input_tokens: 14, output_tokens: 0 }
  const terminal = scenario === 'incomplete'
    ? { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, usage } }
    : { type: 'response.completed', response: { status: 'completed', output, usage } }
  const frames = [{ type: 'response.output_text.delta', delta: 'Discarded partial text' },
    { type: 'response.refusal.delta', delta: 'Raw provider explanation' }, terminal]
  const fetch = vi.fn().mockResolvedValue(new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('')))
  vi.stubGlobal('fetch', fetch)
  const chunks: unknown[] = []
  const result = await chatWithTools({ messages: [{ role: 'system', content: AGENT_CONTENT_POLICY }],
    provider: 'custom', model: 'gpt-6.1-terra', providerBaseUrl: 'https://yunshu.chevolink.com/v1',
    tools: [{ type: 'function', function: { name: 'inspect', description: 'Synthetic', parameters: { type: 'object' } } }],
    providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' }, onChunk: chunk => chunks.push(chunk) })
  expect(result).toMatchObject({ content: AGENT_PROVIDER_REFUSAL_MESSAGE, toolCalls: [], finishReason: 'stop',
    usage: { promptTokens: 14, completionTokens: 0 } })
  expect(chunks).not.toContainEqual(expect.objectContaining({ delta: 'Raw provider explanation' }))
  expect(fetch).toHaveBeenCalledExactlyOnceWith('https://yunshu.chevolink.com/v1/responses', expect.anything())
})

it('maps the existing cover prompt completion filter to 422 without forwarding partial content', async () => {
  const frames = [{ choices: [{ delta: { content: 'Synthetic partial cover prompt' } }] }, ending('content_filter'),
    { usage: { prompt_tokens: 18, completion_tokens: 3 } }]
  const fetch = vi.fn().mockResolvedValue(new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetch)
  const onObservedCompletion = vi.fn()
  const modelRuntime = { tier: 'custom' as const, multiplierBps: 0, provider: 'fixture', modelName: 'image-prompt', baseUrl: 'https://image.example/v1',
    apiKey: 'fake-test-key', reasoningEffort: 'none' as const, reasoningEfforts: ['none' as const], visionEnabled: false, contextWindowTokens: 16000 }
  await expect(generateTextCompletion('Synthetic cover policy', 'Synthetic cover description',
    { userId: 'test', action: 'generateCoverPrompt', explicitModelSelection: true, coverContentPolicy: true, modelRuntime, onObservedCompletion }))
    .rejects.toMatchObject({ status: 422, code: 'COVER_CONTENT_REFUSED' })
  expect(fetch).toHaveBeenCalledOnce()
  expect(onObservedCompletion).not.toHaveBeenCalled()
  expect(prisma.aiUsageLog.update).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ usageSource: 'reported', requestTokens: 18, responseTokens: 3 }),
  }))
})

it('sends the isolated summary once on the selected route at its advertised low effort and keeps missing usage unknown', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"摘要"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'))
  vi.stubGlobal('fetch', fetch)
  const beforeProviderDispatch = vi.fn(async () => { expect(fetch).not.toHaveBeenCalled() })
  const messages: ChatMessage[] = [{ role: 'system', content: '提炼' }, { role: 'user', content: '旧记录' }]
  await chatWithTools({ semanticCompaction: true, beforeProviderDispatch, model: 'bound-model',
    providerApiKey: 'fake-test-key', providerBaseUrl: 'https://example.test/v1', reasoningEffort: 'high',
    reasoningParameterMode: 'native', reasoningEfforts: ['low', 'high'], maxOutputTokens: 8192,
    messages, tools: [], usageLog: { action: 'agentContextCompaction', userId: 'test' } })
  expect(beforeProviderDispatch).toHaveBeenCalledWith('usage')
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe('https://example.test/v1/chat/completions')
  const body = JSON.parse(fetch.mock.calls[0][1].body)
  expect(body).toMatchObject({ model: 'bound-model', messages, reasoning_effort: 'low', max_tokens: 8192 })
  expect(body).not.toHaveProperty('tools')
  expect(vi.mocked(prisma.aiUsageLog.update).mock.calls.at(-1)?.[0].data).toMatchObject({
    usageSource: 'unknown', requestTokens: null, responseTokens: null })
})

it('keeps the chosen text-only route, offers the conditional public-query prompt, and sends past tools as read-only context', async () => {
  const original = '请联网核对月港公告的生效日期。'
  const answer = '这条规则尚未查证。如果当前界面提供「联网查证」，请填写可公开发送的检索词。'
  const messages: ChatMessage[] = [
    { role: 'user', content: '上周仅在站内查询。' },
    { role: 'assistant', content: null, reasoning: 'previous private reasoning', toolCalls: [{ id: 'old', name: 'memory_search', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'old', content: '旧任务没有相关资料' },
    { role: 'user', content: original },
  ]
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`))
  vi.stubGlobal('fetch', fetcher)
  await expect(chatWithTools({ messages, tools: [], provider: 'custom', model: 'existing-text-only', providerBaseUrl: 'https://model.example/v1',
    providerApiKey: 'fixture', textOnlyModel: true, textOnlyWebQuestionRequired: true,
    usageLog: { userId: 'test', action: 'agentLoopTurn', modelTier: 'custom' } })).resolves.toMatchObject({ content: answer, toolCalls: [] })
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://model.example/v1/chat/completions', expect.any(Object))
  const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
  expect(body.model).toBe('existing-text-only')
  expect(body).not.toHaveProperty('tools')
  expect(body.messages).toEqual(expect.arrayContaining([
    { role: 'user', content: original },
    { role: 'user', content: expect.stringContaining('旧任务没有相关资料') },
    { role: 'system', content: expect.stringContaining('若作者当前界面提供「联网查证」') },
  ]))
  expect(body.messages.some((message: { role: string; tool_calls?: unknown }) => message.role === 'tool' || message.tool_calls)).toBe(false)
  expect(JSON.stringify(body)).not.toContain('previous private reasoning')
  expect(messages).toHaveLength(4)
})

it('passes reconstructed reading text to the model without its server-only eviction marker', async () => {
  stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
  await chatWithTools({ messages: [{ role: 'user', content: '原始提示' }, { role: 'user', content: '核对过的材料', sessionReadingMaterial: true }],
    tools: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
  const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
  expect(sent.messages).toEqual([{ role: 'user', content: '原始提示' }, { role: 'user', content: '核对过的材料' }])
})

describe('personalization in actual model requests', () => {
  const messages: ChatMessage[] = [{ role: 'system', content: 'Known author context' }, { role: 'user', content: '请给我三个提纲。' }]
  const options = { messages, tools: [], providerApiKey: 'fake-test-key',
    personalization: { memoryEpoch: 2, message: '语气更亲切。', data: '{"私人称呼":"小景"}' },
    usageLog: { userId: 'test', action: 'agentLoopTurn' } }

  it('encodes current guidance and private context without mutating the source messages', async () => {
    const before = structuredClone(messages)
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
      'data: {"choices":[{"delta":{"content":"先看这三个方向。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\ndata: [DONE]\n\n'))
    vi.stubGlobal('fetch', fetcher)
    await expect(chatWithTools(options)).resolves.toMatchObject({ content: '先看这三个方向。' })
    expect(fetcher).toHaveBeenCalledOnce()
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect(body.messages).toEqual(expect.arrayContaining([
      { role: 'system', content: '语气更亲切。' },
      { role: 'user', content: expect.stringContaining('小景') },
      ...before,
    ]))
    expect(messages).toEqual(before)
  })

  it('does not send a request prepared before a change to memory', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(chatWithTools({ ...options, personalization: { ...options.personalization, memoryEpoch: 1 } }))
      .rejects.toMatchObject({ code: 'PERSONALIZATION_REQUEST_STALE' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not send a prepared legacy request after personalization is withdrawn', async () => {
    const original = env.appEnv
    env.appEnv = 'production'
    try {
      const fetcher = vi.fn()
      vi.stubGlobal('fetch', fetcher)
      await expect(chatWithTools(options)).rejects.toMatchObject({ code: 'PERSONALIZATION_REQUEST_STALE' })
      expect(fetcher).not.toHaveBeenCalled()
    } finally { env.appEnv = original }
  })
})

describe('next prompt from the current response', () => {
  const marker = '[[CHEVOINK_NEXT_PROMPT_1234abcd]]'
  const options = { messages: [], tools: [], providerApiKey: 'fake-test-key', nextPromptMarker: marker, usageLog: { userId: 'test', action: 'test' } }
  const response = (pieces: string[], reason: string, tools?: ReturnType<typeof delta>) => {
    const text = pieces.map(content => ({ choices: [{ delta: { content } }] }))
    stream([...text, ...(tools ? [tools] : []), ending(reason), { usage: { prompt_tokens: 35, completion_tokens: 20 } }]
      .map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n')
  }

  it('never streams the marker or suggested text, and keeps measured usage on one HTTP request', async () => {
    const body = '正文完成。\n\n第二段。\n'
    response(Array.from(`${body}\n${marker} 把最后一段写短一点`), 'stop')
    const visible: string[] = []
    const result = await chatWithTools({ ...options, onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(visible.join('')).toBe(body)
    expect(result).toMatchObject({ content: body, nextPrompt: '把最后一段写短一点', usage: { promptTokens: 35, completionTokens: 20 } })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('returns only the suggestion text when a completed ordinary reply uses the setup envelope', async () => {
    const body = '作品封面已设置。'
    const nextPrompt = '帮我写一版《合成作品》的全书大纲和第一卷细纲，确定主线走向和前三章的具体安排。'
    const envelope = JSON.stringify({ text: nextPrompt, cover: 'applied' })
    response(Array.from(`${body}\n${marker} ${envelope}`), 'stop')
    const visible: string[] = []
    const result = await chatWithTools({ ...options, onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(visible.join('')).toBe(body)
    expect(result).toMatchObject({ content: body, nextPrompt })
    expect(splitNextPrompt(`${body}\n${marker} ${envelope.slice(0, -1)}`, marker, true)).toEqual({ content: body })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('keeps a fenced suggestion private and usable without a second model request', async () => {
    const text = '把刚才的变化补进人物档案。'
    response(Array.from('本章已保存。\n' + marker + '\n```text\n' + text + '\n```'), 'stop')
    const visible: string[] = []
    const result = await chatWithTools({ ...options, onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(visible.join('')).toBe('本章已保存。')
    expect(result.nextPrompt).toBe(text)
    expect(fetch).toHaveBeenCalledOnce()
    expect(splitNextPrompt('完成。\n' + marker + '\n```text\n示例\n其他\n```', marker, true)).toEqual({ content: '完成。' })
  })

  it.each(['length', 'tool_calls', 'stop'])('omits a %s suggestion without changing the answer', async reason => {
    response(['只交付正文。', '\n', reason === 'length' ? marker.slice(0, -4) : marker, ...(reason === 'stop' ? [' 多行\n不是一条'] : reason === 'tool_calls' ? [' 有工具时不展示'] : [])],
      reason, reason === 'tool_calls' ? delta('{}', true) : undefined)
    const visible: string[] = []
    const result = await chatWithTools({ ...options, onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(result.content).toBe('只交付正文。')
    expect(result).not.toHaveProperty('nextPrompt')
    expect(result.finishReason).toBe(reason)
    expect(visible.join('')).toBe(result.content)
  })

  it('keeps an exact answer and normal line breaks if there is no reserved footer', async () => {
    const body = '严格按格式：\r\n  [[CHEVOINK_NEXT_PROMPT_foreign]]\r\n'
    response(Array.from(body), 'stop')
    const visible: string[] = []
    const result = await chatWithTools({ ...options, onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(result.content).toBe(body)
    expect(result).not.toHaveProperty('nextPrompt')
    expect(visible.join('')).toBe(body)
  })

  it('keeps an inline marker visible when it begins a new transport chunk', async () => {
    const prefix = '正文里的示例 '
    response([prefix, marker + ' 后面的原文'], 'stop')
    const visible: string[] = []
    const result = await chatWithTools({ ...options, onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(result.content).toBe(prefix + marker + ' 后面的原文')
    expect(visible.join('')).toBe(result.content)
    expect(result).not.toHaveProperty('nextPrompt')
  })

  it.each([
    { names: ['novel_create'], eligible: true },
    { names: ['novel_update_meta'], eligible: true },
    { names: ['novel_rename', 'novel_update_meta'], eligible: true },
    { names: ['novel_update_meta', 'plan_save'], eligible: false },
    { names: ['plan_save'], eligible: false },
  ])('separates private predictions from tool arguments for $names', async ({ names, eligible }) => {
    const nextPrompt = '帮我生成一张作品封面，并设为当前作品封面。'
    const calls = names.map((name, index) => ({ id: 'call' + index, name, arguments: '{"title":"合成作品"}' }))
    response(Array.from(marker + ' ' + JSON.stringify({ cover: 'missing', text: nextPrompt })), 'tool_calls', {
      choices: [{ delta: { tool_calls: calls.map(({ id, ...fn }, index) => ({ index, id, function: fn })) } }],
    })
    const visible: string[] = []
    const result = await chatWithTools({ ...options, onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(result.content).toBe('')
    expect(visible).toEqual([])
    expect(result.toolCalls).toEqual(calls)
    if (eligible) expect(modelNovelSetupNextPrompt(result, { cover: 'missing' })).toBe(nextPrompt)
    else expect(result).not.toHaveProperty('nextPrompt')
    expect(modelNextPrompt(result)).toBeUndefined()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('checks the prediction against the saved cover state and author preferences', () => {
    const nextPrompt = '帮我生成一张封面并设为作品封面。'
    const proposal = splitNextPrompt(marker + ' ' + JSON.stringify({ cover: 'missing', text: nextPrompt }), marker, false, true)
    expect(modelNovelSetupNextPrompt(proposal, { cover: 'missing' })).toBe(nextPrompt)
    expect(modelNovelSetupNextPrompt(proposal, { cover: 'candidate' })).toBeUndefined()
    expect(modelNovelSetupNextPrompt(proposal, { cover: 'applied' })).toBeUndefined()
    expect(modelNovelSetupNextPrompt(proposal, { cover: 'missing', skipCover: true })).toBeUndefined()
    expect(modelNovelSetupNextPrompt(proposal, { cover: 'missing', skipFollowup: true })).toBeUndefined()
    const vague = splitNextPrompt(marker + ' ' + JSON.stringify({ cover: 'general', text: '接下来你建议怎么做？' }), marker, false, true)
    expect(modelNovelSetupNextPrompt(vague, { cover: 'missing' })).toBeUndefined()
    const outlinePrompt = '帮我整理第一卷的大纲。'
    const outline = splitNextPrompt(marker + ' ' + JSON.stringify({ cover: 'general', text: outlinePrompt }), marker, false, true)
    expect(modelNovelSetupNextPrompt(outline, { cover: 'missing', skipCover: true })).toBe(outlinePrompt)
  })

  it.each(['completed', 'indented CRLF', 'tool call', 'author opt-out', 'explicit skip'] as const)('handles a %s suggestion through Terra Responses', async scenario => {
    const answer = '计划已保存。', suggestion = '帮我复核刚保存的计划。'
    const messages: ChatMessage[] = [{ role: 'user', content: scenario === 'author opt-out' ? '只回复保存结果。不要给后续建议。' : '保存计划。' }]
    const nextPromptMarker = addNextPromptInstruction(messages)
    const separator = scenario === 'indented CRLF' ? '\r\n\t  ' : '\n'
    const proposed = scenario === 'explicit skip' ? '[[CHEVOINK_NO_NEXT_PROMPT]]' : suggestion
    const text = scenario === 'author opt-out' ? answer : [answer, [nextPromptMarker, proposed].join(' ')].join(separator)
    const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]
    stream([
      { type: 'response.output_text.delta', delta: text.slice(0, answer.length + 1) },
      { type: 'response.output_text.delta', delta: text.slice(answer.length + 1, answer.length + 20) },
      { type: 'response.completed', response: { status: 'completed', output: scenario === 'tool call' ? [...output,
        { type: 'function_call', id: 'fc_plan', call_id: 'call_plan', name: 'plan_read', status: 'completed', arguments: '{}' }] : output,
        usage: { input_tokens: 35, output_tokens: 20 } } },
    ].map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''))
    const visible: string[] = []
    const result = await chatWithTools({ ...options, messages, nextPromptMarker, provider: 'custom', model: 'gpt-6.1-terra', providerBaseUrl: 'https://yunshu.chevolink.com/v1',
      tools: [{ type: 'function', function: { name: 'plan_read', description: 'Synthetic', parameters: { type: 'object' } } }],
      onChunk: chunk => { if (chunk.type === 'text-delta') visible.push(chunk.delta) } })
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://yunshu.chevolink.com/v1/responses', expect.objectContaining({
      body: expect.stringContaining('输入框是否显示建议由应用按作者偏好和任务状态决定'),
    }))
    expect(result).toMatchObject({ content: answer, finishReason: scenario === 'tool call' ? 'tool_calls' : 'stop',
      usage: { promptTokens: 35, completionTokens: 20 } })
    expect(result.nextPrompt).toBe(scenario === 'completed' || scenario === 'indented CRLF' ? suggestion : undefined)
    expect(result.nextPromptSuppressed).toBe(scenario === 'explicit skip' ? true : undefined)
    expect(visible.join('')).toBe(answer)
  })
})
describe('lossless tool argument transport', () => {
  it.each([true, false])('automatically changes protocol only with a known zero-charge rejection (%s)', async zeroCharge => {
    const result = { type: 'response.completed', response: { status: 'completed', output: [], usage: { input_tokens: 8, output_tokens: 3 } } }
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: { param: 'reasoning_effort',
      message: 'Function tools with reasoning_effort are not supported in /v1/chat/completions. To use function tools, use /v1/responses.' },
    }, { status: 400 })).mockResolvedValueOnce(new Response(`data: ${JSON.stringify(result)}\n\n`))
    vi.stubGlobal('fetch', fetch)
    const observedRejection = zeroCharge ? {
      billingStatus: 'provider_rejected', usageSource: 'prepared', creditChargeMilli: 0, reservedCreditMilli: 0,
      requestTokens: null, responseTokens: null, promptCacheHitTokens: null, promptCacheMissTokens: null, billingEvidence: null,
    } as Awaited<ReturnType<typeof prisma.aiUsageLog.findUnique>> : null
    vi.mocked(prisma.aiUsageLog.findUnique).mockResolvedValueOnce(observedRejection).mockResolvedValueOnce(observedRejection)
    const baseUrl = 'https://adaptive.example/v1'
    const invocation = chatWithTools({ provider: 'custom', model: 'unknown-alias', providerBaseUrl: baseUrl,
      providerApiKey: 'synthetic-key-' + zeroCharge, reasoningEffort: 'high', messages: [{ role: 'user', content: 'Synthetic' }],
      tools: [{ type: 'function', function: { name: 'inspect', description: 'fixture', parameters: { type: 'object' } } }],
      usageLog: { userId: 'adaptive-test', action: 'fixture', modelTier: 'custom' },
    })
    if (zeroCharge) {
      await expect(invocation).resolves.toMatchObject({ usage: { promptTokens: 8, completionTokens: 3 } })
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([baseUrl + '/chat/completions', baseUrl + '/responses'])
      expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ reasoning: { effort: 'high' } })
    } else {
      await expect(invocation).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' })
      expect(fetch).toHaveBeenCalledOnce()
    }
  })

  it.each(['native', 'omit'] as const)('routes Terra tools through Responses with %s reasoning', async reasoningParameterMode => {
    const tools = [{ type: 'function' as const, function: { name: 'chapter_read', description: 'Read a chapter',
      strict: false, parameters: { type: 'object', properties: { chapterId: { type: 'string' } }, required: ['chapterId'] } } }]
    const response = (items: unknown[], usage = { input_tokens: 23, output_tokens: 7, total_tokens: 30, input_tokens_details: { cached_tokens: 3 } }) =>
      new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: items, usage } })}\n\n`)
    const reasoningItem = { type: 'reasoning', id: 'rs_synthetic', encrypted_content: 'opaque-synthetic', summary: [] }
    const fetch = vi.fn()
      .mockResolvedValueOnce(response([reasoningItem, { type: 'function_call', id: 'fc_synthetic', call_id: 'call_synthetic',
        name: 'chapter_read', status: 'completed', arguments: '{"chapterId":"synthetic"}' }]))
      .mockResolvedValueOnce(response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Read.' }] }]))
      .mockResolvedValueOnce(response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Read.' }] }]))
    vi.stubGlobal('fetch', fetch)
    const messages: ChatMessage[] = [{ role: 'user', content: 'Read the synthetic chapter' }]
    const options = { model: 'gpt-6.1-terra', provider: 'custom', providerBaseUrl: 'https://yunshu.chevolink.com/v1/',
      providerApiKey: 'fake-test-key', reasoningEffort: 'high' as const, reasoningParameterMode, maxOutputTokens: 2000,
      usageLog: { userId: 'test', action: 'fixture' } }

    const result = await chatWithTools({ ...options, messages, tools, toolChoice: 'required' })
    expect(result).toMatchObject({ finishReason: 'tool_calls',
      toolCalls: [{ id: 'call_synthetic', name: 'chapter_read', arguments: '{"chapterId":"synthetic"}' }],
      usage: { promptTokens: 23, completionTokens: 7, promptCacheHitTokens: 3, promptCacheMissTokens: 20 } })
    expect(fetch.mock.calls[0][0]).toBe('https://yunshu.chevolink.com/v1/responses')
    expect(fetch.mock.calls[0][1].redirect).toBe('error')
    const first = JSON.parse(fetch.mock.calls[0][1].body)
    expect(first).toMatchObject({ model: options.model, input: messages, max_output_tokens: 2000, store: false,
      stream: true, tool_choice: 'required', tools: [{ type: 'function', ...tools[0].function }] })
    expect(first.reasoning).toEqual(reasoningParameterMode === 'native' ? { effort: 'high' } : undefined)
    expect(first).not.toHaveProperty('reasoning_effort')
    expect(first).not.toHaveProperty('max_tokens')

    const next: ChatMessage[] = [...messages,
      { role: 'assistant', content: null, toolCalls: result.toolCalls, responsesContinuation: result.responsesContinuation },
      { role: 'tool', toolCallId: 'call_synthetic', content: 'Read receipt' }]
    const answer = await chatWithTools({ ...options, tools: [], messages: next })
    expect(answer).toMatchObject({ finishReason: 'stop', content: 'Read.' })
    expect(fetch.mock.calls[1][0]).toBe('https://yunshu.chevolink.com/v1/responses')
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ input: [...messages, reasoningItem,
      { type: 'function_call', call_id: 'call_synthetic', name: 'chapter_read', arguments: '{"chapterId":"synthetic"}' },
      { type: 'function_call_output', call_id: 'call_synthetic', output: 'Read receipt' }] })
    await chatWithTools({ ...options, providerApiKey: 'another-fixture-key', tools: [], messages: next })
    expect(JSON.parse(fetch.mock.calls[2][1].body).input).not.toContainEqual(reasoningItem)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it.each([
    { model: 'gpt-6.1-terra', baseUrl: 'https://yunshu.chevolink.com/v1', withTools: false },
    { model: 'gpt-6-luna', baseUrl: 'https://yunshu.chevolink.com/v1', withTools: true },
    { model: 'gpt-6.1-terra', baseUrl: 'https://other-gateway.example/v1', withTools: true },
  ])('keeps Chat Completions on other calls and gateways ($model / $withTools / $baseUrl)', async ({ model, baseUrl, withTools }) => {
    const fetch = vi.fn(async (_url: unknown, _init: unknown) => new Response('data: [DONE]\n\n'))
    vi.stubGlobal('fetch', fetch)
    await chatWithTools({ model, providerBaseUrl: baseUrl, providerApiKey: 'fake-test-key', reasoningEffort: 'high',
      messages: [], tools: withTools ? [{ type: 'function', function: { name: 'fixture', description: 'fixture', parameters: { type: 'object' } } }] : [],
      usageLog: { userId: 'test', action: 'fixture' } })
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0]).toMatchObject([`${baseUrl}/chat/completions`, { body: expect.stringContaining('"reasoning_effort":"high"') }])
  })

  it('sends the import tool as an object to a gateway that rejects root unions', async () => {
    const presentation = toOpenAIToolPresentation(novelImportTool)
    const old = { type: 'function' as const, function: {
      name: novelImportTool.name, ...presentation, parameters: toOpenAIParameters(novelImportTool.parameters),
    } }
    const current = { ...old, function: { ...old.function, ...presentation } }
    const fetch = vi.fn(async (_url, init) => {
      const { tools: [tool] } = JSON.parse(String(init?.body))
      if (tool.function.parameters.oneOf) {
        expect(tool).toEqual(old)
        return Response.json({ error: { param: 'tools[0].function.parameters' } }, { status: 400 })
      }
      expect(tool).toEqual(current)
      expect(tool.function.parameters.properties.action.enum).toEqual(['prepare', 'status', 'commit'])
      return new Response(`data: ${JSON.stringify(ending('stop'))}\n\ndata: [DONE]\n\n`)
    })
    vi.stubGlobal('fetch', fetch)
    const options = { messages: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'fixture' } }
    await expect(chatWithTools({ ...options, tools: [old] })).rejects.toThrow()
    expect(await chatWithTools({ ...options, tools: [current] })).toMatchObject({ finishReason: 'stop' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('sends explicit non-strict optional tools unchanged before one compatible gateway response', async () => {
    const presentation = toOpenAIToolPresentation(chapterCreateTool, { novelId: 'synthetic', writing: {
      version: 1, kind: 'bounded', targets: [{ orderIndex: 7, chapterId: null }], titleAndBodyOnly: false, repairAuthorized: false,
      tailVolume: { version: 1, targetOrderIndex: 7, previousChapterId: 'synthetic-previous', previousRevision: 3 } } })
    const tools = [{ type: 'function' as const, function: { name: chapterCreateTool.name, ...presentation } }]
    const original = structuredClone(tools)
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      expect(body.tools).toEqual(original)
      const fn = body.tools[0].function
      const gatewayRequired = fn.strict === false ? fn.parameters.required : Object.keys(fn.parameters.properties)
      expect(gatewayRequired).toEqual(['title'])
      expect(fn.parameters.properties).toHaveProperty('newVolume')
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'synthetic', function: { name: fn.name, arguments: '{"title":"Synthetic next chapter"}' } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`)
    }))
    const result = await chatWithTools({ messages: [], tools, providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'fixture' } })
    expect(result.toolCalls).toEqual([{ id: 'synthetic', name: 'chapter_create', arguments: '{"title":"Synthetic next chapter"}' }])
    expect(tools).toEqual(original)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('routes both Agent and auxiliary text through the owned local transport, retaining real reasoning and usage', async () => {
    const ready = vi.spyOn(localTransport, 'assertLocalModelReady').mockResolvedValue()
    const payload = 'data: {"choices":[{"delta":{"content":"ready","reasoning_content":"actual reasoning"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n'
    const local = vi.spyOn(localTransport, 'localModelFetch').mockImplementation(async () => new Response(payload, { headers: { 'content-type': 'text/event-stream' } }))
    const network = vi.fn(); vi.stubGlobal('fetch', network)
    const runtime = { tier: 'custom' as const, multiplierBps: 0, provider: 'local-openai', modelName: 'model', baseUrl: 'http://127.0.0.1:7863/v1', apiKey: 'dedicated-key', reasoningEffort: 'none' as const, reasoningEfforts: ['none' as const], visionEnabled: false, contextWindowTokens: 16000 }
    try {
      const main = await chatWithTools({ messages: [], tools: [], provider: runtime.provider, providerBaseUrl: runtime.baseUrl, providerApiKey: runtime.apiKey, model: runtime.modelName,
        usageLog: { userId: 'test', action: 'test', modelTier: 'custom', multiplierBps: 0 } })
      expect(main.content).toBe('ready'); expect(main.reasoning).toBe('actual reasoning'); expect(main.usage.promptTokens).toBe(12)
      expect(await generateTextCompletion('system', 'user', { userId: 'test', action: 'test', modelRuntime: runtime })).toBe('ready')
      expect(local).toHaveBeenCalledTimes(2); expect(network).not.toHaveBeenCalled()
      expect(local.mock.calls.every(([input]) => input.userId === 'test' && input.provider === 'local-openai')).toBe(true)
    } finally { ready.mockRestore(); local.mockRestore() }
  })
  it.each([
    { source: 'builtin', provider: 'Ant Ling', baseUrl: 'https://api.ant-ling.com/v1', model: 'Ling-3.0-flash' },
    { source: 'byok', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash' },
    { source: 'proxy', provider: 'Ant Ling', baseUrl: 'https://proxy.example/v1', model: 'Ling-3.0-flash' },
    { source: 'alias', provider: 'opaque', baseUrl: 'https://proxy.example/v1', model: 'author-model', reasoningParameterMode: 'omit', thinkingEnabled: false },
    { source: 'alias', provider: 'opaque', baseUrl: 'https://proxy.example/v1', model: 'author-model', reasoningParameterMode: 'native', thinkingEnabled: true },
  ] satisfies Array<Pick<ProviderCompatibilityRoute, 'source' | 'provider' | 'baseUrl' | 'model'> & Partial<ProviderCompatibilityRoute>>)('binds offline $source matrix observations to the actual legacy request encoder', async input => {
    const route: ProviderCompatibilityRoute = { ...input, executor: 'legacy', purpose: 'tool_turn',
      reasoningEffort: 'high', toolsPresent: true, toolChoice: 'required', maxOutputTokens: 2000,
      outputTokenParameter: 'max_completion_tokens', schemaFingerprint: 'fixture-strict-schema' }
    const matrix = buildProviderCompatibilitySnapshot({ route, observedAt: '2026-10-11T12:00:00Z',
      codeRevision: 'fixture', configurationPointers: ['tests/unit/ai-tool-stream.test.ts'] })
    const tools = [{ type: 'function' as const, function: { name: 'chapter_read', description: 'fixture', strict: true,
      parameters: { type: 'object', properties: { chapterId: { type: 'string' } }, required: ['chapterId'], additionalProperties: false } } }]
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages: [], tools, provider: route.provider, providerBaseUrl: route.baseUrl, model: route.model,
      reasoningEffort: route.reasoningEffort, reasoningParameterMode: route.reasoningParameterMode, thinkingEnabled: route.thinkingEnabled,
      toolChoice: route.toolChoice, maxOutputTokens: route.maxOutputTokens, outputTokenParameter: route.outputTokenParameter,
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'fixture', modelTier: 'custom' } })
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(matrix.route.endpoint)
    expect({ ...(body.thinking ? { thinking: body.thinking } : {}), ...(body.reasoning_effort ? { reasoning_effort: body.reasoning_effort } : {}) })
      .toEqual(matrix.requestEncoding?.reasoning)
    expect(body.tool_choice ? { tool_choice: body.tool_choice } : {}).toEqual(matrix.requestEncoding?.toolChoice)
    expect(body.max_completion_tokens).toBe(2000)
    expect(body).not.toHaveProperty('max_tokens')
    expect(body.tools).toEqual(tools)
    expect(matrix.capabilities.strict_schema_subset.status).toBe('unknown')
    expect(matrix.capabilities.non_thinking.status).toBe('unknown')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('associates interleaved out-of-order tool indices and preserves reasoning plus final usage', async () => {
    const frame = (tool_calls: unknown[], reasoning_content?: string) => ({ choices: [{ delta: { tool_calls, reasoning_content } }] })
    const frames = [
      frame([{ index: 1, id: 'second', function: { name: 'chapter_read', arguments: '{"chapterId":"' } }], 'protocol reasoning'),
      frame([{ index: 0, id: 'first', function: { name: 'novel_get', arguments: '{"novelId":' } }]),
      frame([{ id: 'second', function: { arguments: '第二章"}' } }, { index: 0, function: { arguments: '"novel"}' } }]),
      ending('tool_calls'),
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 60 } } },
    ]
    stream(frames.map(value => `data: ${JSON.stringify(value)}\r\n\r\n`).join(''))
    const result = await invoke()
    expect(result.toolCalls).toEqual([
      { id: 'first', name: 'novel_get', arguments: '{"novelId":"novel"}' },
      { id: 'second', name: 'chapter_read', arguments: '{"chapterId":"第二章"}' },
    ])
    expect(result.reasoning).toBe('protocol reasoning')
    expect(result.usage).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 120, promptCacheHitTokens: 60, promptCacheMissTokens: 40 })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('keeps the final upstream counts even for repeated oversized usage frames', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const usage = { prompt_tokens: 294351, completion_tokens: 436, total_tokens: 294787,
        prompt_tokens_details: { cached_tokens: 255562 } }
      const frames = [{ choices: [{ delta: { content: '完成' } }] }, ending('stop'), { choices: [], usage }, { choices: [], usage }]
      stream(frames.map(value => `data: ${JSON.stringify(value)}\r\n\r\n`).join(''))
      const result = await invoke()
      expect(result.usage).toMatchObject({ promptTokens: 294351, promptCacheHitTokens: 255562, promptCacheMissTokens: 38789 })
      expect(warning).toHaveBeenCalledWith('[ai-input-usage-anomaly]', expect.objectContaining({
        requestBytes: expect.any(Number), reportedInput: 294351, reportedCached: 255562,
        firstUsage: expect.objectContaining({ input: 294351, cached: 255562 }), interrupted: false,
      }))
      expect(fetch).toHaveBeenCalledOnce()
    } finally { warning.mockRestore() }
  })

  it('rejects ambiguous fragments after multiple call identities without retry', async () => {
    const frames = [{ choices: [{ delta: { tool_calls: [
      { index: 0, id: 'one', function: { name: 'chapter_read', arguments: '{' } },
      { index: 1, id: 'two', function: { name: 'chapter_read', arguments: '{' } },
    ] } }] }, { choices: [{ delta: { tool_calls: [{ function: { arguments: '}' } }] } }] }, ending('tool_calls')]
    stream(frames.map(value => `data: ${JSON.stringify(value)}\n\n`).join(''))
    await expect(invoke()).rejects.toThrow('无法安全关联')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each(['none', 'high'] as const)('sends Ling %s thinking mode and preserves split native tool arguments', async reasoningEffort => {
    const first = '{"tasks":[{"goal":"'
    const second = '核对河防","beats":["察看旧堤"]}]}'
    stream(`data: ${JSON.stringify(delta(first, true))}\r\n\r\ndata: ${JSON.stringify(delta(second))}\r\n\r\ndata: ${JSON.stringify(ending('tool_calls'))}\r\n\r\n`)
    const tools = [{ type: 'function' as const, function: { name: 'scene_task_build', description: 'test', parameters: { type: 'object' } } }]
    const result = await chatWithTools({ messages: [], tools, provider: 'Ant Ling', providerBaseUrl: 'https://api.ant-ling.com/v1',
      model: 'Ling-3.0-flash', reasoningEffort, providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body.thinking).toEqual({ type: reasoningEffort === 'none' ? 'disabled' : 'enabled' })
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(body.tools).toEqual(tools)
    expect(result.toolCalls).toEqual([{ id: 'call', name: 'scene_task_build', arguments: first + second }])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['native', 'omit'] as const)('preserves a separately verified thinking switch with %s effort protocol', async reasoningParameterMode => {
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages: [], tools: [], provider: 'deepseek', reasoningEffort: 'high',
      reasoningParameterMode, thinkingEnabled: true, providerApiKey: 'fake-test-key',
      usageLog: { userId: 'test', action: 'test', modelTier: 'custom' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body.thinking).toEqual({ type: 'enabled' })
    if (reasoningParameterMode === 'native') expect(body.reasoning_effort).toBe('high')
    else expect(body).not.toHaveProperty('reasoning_effort')
  })
  it.each(['native', 'omit'] as const)('uses verified custom protocol %s instead of provider-name inference', async reasoningParameterMode => {
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages: [], tools: [], provider: 'deepseek', model: 'custom-alias', reasoningEffort: 'medium',
      reasoningParameterMode, outputTokenParameter: 'max_completion_tokens', maxOutputTokens: 2000,
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test', modelTier: 'custom' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body.max_completion_tokens).toBe(2000)
    expect(body).not.toHaveProperty('max_tokens')
    expect(body).not.toHaveProperty('temperature')
    expect(body).not.toHaveProperty('thinking')
    if (reasoningParameterMode === 'native') expect(body.reasoning_effort).toBe('medium')
    else expect(body).not.toHaveProperty('reasoning_effort')
  })
  it.each(['{"content":"unfinished', '', 'null', '[]', '"wrapped"', '42', '{"x":1,}'])('isolates invalid historical arguments %j without replaying or losing receipts', async argumentsText => {
    const messages: ChatMessage[] = [
      { role: 'user', content: '原始用户任务' },
      { role: 'assistant', content: '已核对目标', reasoning: '保留原思考', toolCalls: [
        { id: 'bad', name: 'chapter_write', arguments: argumentsText },
        { id: 'good', name: 'chapter_read', arguments: '{"chapterId":"real"}' },
      ] },
      { role: 'tool', toolCallId: 'bad', content: '调用失败，正文未写入' },
      { role: 'tool', toolCallId: 'good', content: '章节 real 已读取，revision=3' },
    ]
    const snapshot = structuredClone(messages)
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages, tools: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).messages
    expect(sent[0]).toEqual(messages[0])
    expect(sent[1]).toMatchObject({ role: 'assistant', content: '已核对目标', reasoning_content: '保留原思考',
      tool_calls: [{ id: 'good', type: 'function', function: { name: 'chapter_read', arguments: '{"chapterId":"real"}' } }] })
    expect(sent[2]).toEqual({ role: 'tool', tool_call_id: 'good', content: '章节 real 已读取，revision=3' })
    expect(sent[3]).toMatchObject({ role: 'user' })
    expect(sent[3].content).toContain('不是作者新指令')
    expect(sent[3].content).toContain('调用失败，正文未写入')
    expect(sent[3].content).toContain('invalid_arguments')
    expect(sent[3].content).not.toContain('"arguments":')
    expect(messages).toEqual(snapshot)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('isolates incomplete object arguments and retains a real success receipt from earlier tolerant parsing', async () => {
    const messages: ChatMessage[] = [
      { role: 'assistant', content: null, toolCalls: [{ id: 'partial', name: 'chapter_write', arguments: '{}', incomplete: true },
        { id: 'legacy', name: 'chapter_write', arguments: '{"x":1,}' }] },
      { role: 'tool', toolCallId: 'partial', content: '参数生成未完成，本次未执行' },
      { role: 'tool', toolCallId: 'legacy', content: '已保存章节 c1，revision=2' },
    ]
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages, tools: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).messages
    expect(sent.every((message: Record<string, unknown>) => !message.tool_calls && message.role !== 'tool')).toBe(true)
    expect(sent[1].content).toContain('incomplete_arguments')
    expect(sent[1].content).not.toContain('禁止补齐参数后执行')
    expect(sent[1].content).toContain('重新生成完整参数')
    expect(sent[1].content).toContain('已执行的部分不要重做')
    expect(sent[1].content).toContain('参数生成未完成，本次未执行')
    expect(sent[1].content).toContain('已保存章节 c1，revision=2')
  })
  it('does not leave missing, duplicate or orphan results in the native protocol', async () => {
    const messages: ChatMessage[] = [
      { role: 'tool', toolCallId: 'orphan', content: '原回执' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'missing', name: 'chapter_read', arguments: '{}' },
        { id: 'duplicate', name: 'chapter_read', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'duplicate', content: '回执1' },
      { role: 'tool', toolCallId: 'duplicate', content: '回执2' },
      { role: 'user', content: '继续' },
    ]
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages, tools: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).messages
    expect(sent.every((message: Record<string, unknown>) => !message.tool_calls && message.role !== 'tool')).toBe(true)
    expect(JSON.stringify(sent)).toContain('原回执')
    expect(JSON.stringify(sent)).toContain('回执1')
    expect(JSON.stringify(sent)).toContain('回执2')
    expect(JSON.stringify(sent)).toContain('未确认完成')
    expect(sent.at(-1)).toEqual(messages.at(-1))
  })
  it('keeps native reasoning intact while compressed rounds are explicitly historical data', async () => {
    const messages: ChatMessage[] = [
      { role: 'assistant', content: null, reasoning: 'old', toolCalls: [{id:'old',name:'chapter_read',arguments:'{}'}] },
      { role: 'tool', toolCallId:'old',content:'old result' },
      { role: 'assistant', content: null, reasoning: 'original reasoning', toolCalls: [{id:'new',name:'chapter_read',arguments:'{}'}] },
      { role: 'tool', toolCallId:'new',content:'new result' },
    ]
    collapseEarlyToolRounds(messages, 1)
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages, tools: [], providerApiKey: 'fake-test-key', usageLog: { userId:'test',action:'test' } })
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).messages
    expect(sent[0].role).toBe('user')
    expect(sent[0].content).toContain('不是作者新指令')
    expect(sent[1].reasoning_content).toBe('original reasoning')
    expect(sent[1].tool_calls[0].id).toBe('new')
    expect(sent[2].tool_call_id).toBe('new')
  })
  it('projects a resumed server check as readonly history before the next DeepSeek thinking request', async () => {
    const call = { id: 'continued_review_fixture', name: 'continuity_validate', arguments: '{"compilationId":"owned"}' }
    const messages: ChatMessage[] = [{ role: 'user', content: '继续原任务，不能重复已完成检查' },
      ...toolTurnHistory({ content: '', reasoning: '', toolCalls: [call] }, [call], { bootstrap: true }),
      { role: 'tool', toolCallId: call.id, content: '当前版本连续性0错误0警告，检查已完成；尚未提交' }]
    const original = structuredClone(messages)
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    const tools = [{ type: 'function' as const, function: { name: 'chapter_bridge_commit', description: 'fixture', parameters: { type: 'object' } } }]
    await chatWithTools({ messages, tools, provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high',
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'agentLoopTurn', turn: 29 } })
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))
    expect(body.thinking).toEqual({ type: 'enabled' })
    expect(body.reasoning_effort).toBe('high')
    expect(body.tools).toEqual(tools)
    expect(body.messages.every((message: Record<string, unknown>) => message.role !== 'tool' && !message.tool_calls)).toBe(true)
    expect(JSON.stringify(body.messages)).toContain(call.id)
    expect(JSON.stringify(body.messages)).toContain('0错误0警告')
    expect(JSON.stringify(body.messages)).toContain('尚未提交')
    expect(JSON.stringify(body.messages)).not.toContain('orphan_result')
    expect(JSON.stringify(body.messages)).not.toContain('无法唯一配对')
    expect(JSON.stringify(body.messages)).not.toContain('"arguments"')
    expect(messages).toEqual(original)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it.each(['duplicate-marker', 'duplicate-receipt'] as const)('isolates %s instead of certifying an ambiguous scheduled receipt', async scenario => {
    const call = { id: 'ambiguous-scheduled', name: 'continuity_validate', arguments: '{}' }
    const [marker] = toolTurnHistory({ content: '', reasoning: '', toolCalls: [call] }, [call], { bootstrap: true })
    if (marker.role !== 'user' || typeof marker.content !== 'string') throw Error('Expected readonly scheduled history')
    if (scenario === 'duplicate-marker') {
      const rows = JSON.parse(marker.content.slice(marker.content.indexOf('\n') + 1))
      marker.content = marker.content.slice(0, marker.content.indexOf('\n') + 1) + JSON.stringify([...rows, ...rows])
    }
    const receipt: ChatMessage = { role: 'tool', toolCallId: call.id, content: 'Actual receipt, not a second execution' }
    const messages: ChatMessage[] = [marker, receipt, ...(scenario === 'duplicate-receipt' ? [receipt] : [])]
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages, tools: [], provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high',
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const sent = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).messages
    expect(JSON.stringify(sent)).toContain('orphan_result')
    expect(sent.every((message: Record<string, unknown>) => message.role !== 'tool' && !message.tool_calls)).toBe(true)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('keeps a genuine native call paired when a scheduled marker collides with its ID', async () => {
    const call = { id: 'collision', name: 'chapter_read', arguments: '{}' }
    const messages: ChatMessage[] = [...toolTurnHistory({ content: '', reasoning: '', toolCalls: [call] }, [call], { bootstrap: true }),
      { role: 'assistant', content: null, reasoning: 'Actual provider reasoning', toolCalls: [call] },
      { role: 'tool', toolCallId: call.id, content: 'Actual native read receipt' }]
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages, tools: [], provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high',
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const sent = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).messages
    expect(sent.filter((message: Record<string, unknown>) => message.role === 'tool')).toEqual([
      { role: 'tool', tool_call_id: call.id, content: 'Actual native read receipt' }])
    expect(JSON.stringify(sent)).not.toContain('orphan_result')
    expect(fetch).toHaveBeenCalledOnce()
  })
  it.each(['high', 'none'] as const)('keeps original and empty reasoning through mixed native/server history in %s mode', async reasoningEffort => {
    const native = { id: 'native', name: 'chapter_read', arguments: '{}' }
    const scheduled = { id: 'scheduled', name: 'continuity_validate', arguments: '{}' }
    const plain = { content: '已读取', reasoning: '真实普通轮思考', toolCalls: [] }
    const messages: ChatMessage[] = [
      ...toolTurnHistory(plain, []),
      ...toolTurnHistory({ content: '', reasoning: '真实工具轮思考', toolCalls: [native] }, [scheduled, native]),
      { role: 'tool', toolCallId: scheduled.id, content: '服务端检查成功，正文未修改' },
      { role: 'tool', toolCallId: native.id, content: '读取成功' },
      ...toolTurnHistory({ content: '没有原生思考内容', reasoning: '', toolCalls: [] }, []),
    ]
    releaseCompletedReasoning(messages)
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    const tools = [{ type: 'function' as const, function: { name: 'chapter_read', description: 'fixture', parameters: { type: 'object' } } }]
    await chatWithTools({ messages, tools, provider: 'deepseek', model: 'deepseek-flash', reasoningEffort,
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))
    const assistants = body.messages.filter((message: Record<string, unknown>) => message.role === 'assistant')
    expect(assistants).toHaveLength(2)
    expect(assistants[0]).toMatchObject({ reasoning_content: '真实工具轮思考', tool_calls: [{ id: native.id }] })
    expect(assistants[1].reasoning_content).toBe('')
    expect(body.messages.filter((message: Record<string, unknown>) => message.role === 'tool')).toEqual([
      { role: 'tool', tool_call_id: native.id, content: '读取成功' }])
    expect(JSON.stringify(body.messages)).toContain('服务端检查成功，正文未修改')
    expect(JSON.stringify(body.messages)).not.toContain('orphan_result')
    expect(body.thinking.type).toBe(reasoningEffort === 'none' ? 'disabled' : 'enabled')
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('keeps text-recovered calls out of native protocol without inventing reasoning', () => {
    const call = { id: 'recovered', name: 'chapter_read', arguments: '{}' }
    const result = { content: 'text protocol', reasoning: '原响应的真实思考', toolCalls: [] }
    const history = toolTurnHistory(result, [call], { recoveredText: true })
    expect(history[0]).toMatchObject({ role: 'user' })
    expect(history[1]).toEqual({ role: 'assistant', content: null, reasoning: result.reasoning })
    expect(JSON.stringify(history)).not.toContain('"arguments"')
    expect(result.content).toBe('text protocol')
  })
  it('withholds a rejected completion claim while returning its exact native reasoning to DeepSeek', async () => {
    const result = { content: '尚未处理却声称全部建议已经应用', reasoning: '模型原生思考，必须逐字保留', toolCalls: [] }
    const messages = toolTurnHistory(result, [], { withholdText: true })
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    const tools = [{ type: 'function' as const, function: { name: 'chapter_bridge_commit', description: 'fixture', parameters: { type: 'object' } } }]
    await chatWithTools({ messages, tools, provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'high',
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))
    expect(body.messages).toEqual([{ role: 'assistant', content: '', reasoning_content: result.reasoning }])
    expect(JSON.stringify(body.messages)).not.toContain(result.content)
    expect(result.content).toBe('尚未处理却声称全部建议已经应用')
    expect(body.thinking).toEqual({ type: 'enabled' })
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('closes a deferred native commit with its real local refusal before a server replacement receipt', async () => {
    const commit = { id: 'native-commit', name: 'chapter_bridge_commit', arguments: '{}' }
    const messages: ChatMessage[] = [...toolTurnHistory({ content: '', reasoning: '真实提交提议思考', toolCalls: [commit] }, [commit]),
      { role: 'tool', toolCallId: commit.id, content: '本次未执行提交；先完成检查。' },
      { role: 'tool', toolCallId: 'replacement-check', content: '替代检查完成，仍未提交。' }]
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages, tools: [], providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const sent = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).messages
    expect(sent[0]).toMatchObject({ role: 'assistant', reasoning_content: '真实提交提议思考', tool_calls: [{ id: commit.id }] })
    expect(sent[1]).toEqual({ role: 'tool', tool_call_id: commit.id, content: '本次未执行提交；先完成检查。' })
    expect(sent[2].role).toBe('user')
    expect(sent[2].content).toContain('仍未提交')
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('classifies a terminated stream without executing partial tools or retrying the request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('terminated')) },
    }))))
    await expect(invoke()).rejects.toMatchObject({ code: 'AI_PROVIDER_INCOMPLETE' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('classifies a connection-level transport failure without retrying the request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    await expect(invoke()).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR', status: 502 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  describe.each(['deepseek-flash', 'gemini-fixture', 'glm-fixture', 'gpt-fixture', 'claude-sonnet-5-5', 'unknown-alias'])('compatible route %s', model => {
    it.each([
      ['medium', 'unknown', undefined], ['high', 'unknown', undefined], ['max', 'unknown', undefined],
      ['high', 'verified', true], ['high', 'verified', false], ['high', 'unconfirmed', false], ['high', 'unsupported', false],
    ] as const)('preserves the model with effort %s, tools %s and thinking %s', async (effort, status, thinkingEnabled) => {
      const { readStoredModelCapabilities } = await vi.importActual<typeof import('../../api/lib/credits.js')>('../../api/lib/credits.js')
      const { isTextOnlyModel } = await import('../../api/lib/agent/public-web-verification.js')
      const runtime = readStoredModelCapabilities({ reasoningEfforts: [effort], defaultReasoningEffort: effort,
        ...(thinkingEnabled !== undefined ? { thinkingEnabled } : {}),
        ...(status === 'unknown' ? {} : { capabilityValidation: { version: 1, text: 'verified', tools: status } }) })
      const textOnlyModel = isTextOnlyModel(runtime)
      const tools = [{ type: 'function' as const, function: { name: 'scene_task_build', description: 'fixture', parameters: { type: 'object' } } }]
      const chunks = status === 'unsupported'
        ? [{ choices: [{ delta: { content: '只读回复' }, finish_reason: 'stop' }] }]
        : [delta('{}', true), ending('tool_calls')]
      stream(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n')
      const result = await chatWithTools({ model, textOnlyModel, tools: textOnlyModel ? [] : tools, provider: 'custom',
        providerApiKey: 'fixture', providerBaseUrl: 'https://fixture.invalid/v1', messages: [{ role: 'user', content: '核对' }],
        reasoningEffort: runtime.defaultReasoningEffort, thinkingEnabled: runtime.thinkingEnabled,
        usageLog: { userId: 'test', action: 'workspaceAgent' } })
      expect(fetch).toHaveBeenCalledOnce()
      const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))
      expect(body.model).toBe(model)
      expect(body.tools).toEqual(status === 'unsupported' ? undefined : tools)
      if (status === 'unsupported') expect(result).toMatchObject({ content: '只读回复', toolCalls: [] })
      else expect(result.toolCalls).toMatchObject([{ name: 'scene_task_build' }])
    })
  })
  it('requests native tool calls during correction without changing the allowed tool list', async () => {
    stream(`data: ${JSON.stringify(delta('{}', true))}\n\ndata: ${JSON.stringify(ending('tool_calls'))}\n\n`)
    const tools = [{ type: 'function' as const, function: { name: 'scene_task_build', description: 'test', parameters: { type: 'object' } } }]
    const result = await chatWithTools({ messages: [], tools, toolChoice: 'required', provider: 'openai', providerBaseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1', reasoningEffort: 'none', providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body.tool_choice).toBe('required')
    expect(body.tools).toEqual(tools)
    expect(result.toolCalls).toHaveLength(1)
  })
  it.each(['claude-sonnet-5-5', 'anthropic/claude-opus-5.5', 'claude-sonnet-5-5-20261201'])('allows native correction without forcing a Claude tool on %s', async model => {
    stream(`data: ${JSON.stringify(delta('{}', true))}\n\ndata: ${JSON.stringify(ending('tool_calls'))}\n\n`)
    const tools = [{ type: 'function' as const, function: { name: 'chapter_edit_range', description: 'test', parameters: { type: 'object' } } }]
    const result = await chatWithTools({ messages: [{ role: 'user', content: '修改本章' }],
      tools, toolChoice: 'required', provider: 'custom', providerBaseUrl: 'https://fixture.invalid/v1', model,
      reasoningEffort: 'high', reasoningParameterMode: 'native', providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'workspaceAgent' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body).not.toHaveProperty('tool_choice')
    expect(body).toMatchObject({ model, tools, reasoning_effort: 'high' })
    expect(result.toolCalls).toHaveLength(1)
    expect(fetch).toHaveBeenCalledOnce()
  })
  it.each([
    ['deepseek/alias', 'https://fixture.invalid/v1'],
    ['alias', 'https://gateway.deepseek.com/v1'],
    ['deepseek_v4', 'https://fixture.invalid/v1'],
    ['deepseek-flash', 'https://fixture.invalid/v1'],
  ])('agrees on thinking history and tool choice for BYOK %s via %s', async (model, providerBaseUrl) => {
    const switchOnly = model === 'deepseek-flash'
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    const tools = [{ type: 'function' as const, function: { name: 'chapter_read', description: 'test', parameters: { type: 'object' } } }]
    await chatWithTools({ messages: [
      { role: 'assistant', content: null, toolCalls: [{ id: 'old', name: 'chapter_read', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'old', content: '已读原稿' },
    ], tools, toolChoice: 'required', provider: 'custom', providerBaseUrl, model,
    reasoningEffort: switchOnly ? 'none' : 'high',
    ...(switchOnly ? { thinkingEnabled: true, reasoningParameterMode: 'omit' as const } : {}),
    providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'workspaceAgent' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body).not.toHaveProperty('tool_choice')
    expect(body.tools).toEqual(tools)
    if (switchOnly) {
      expect(body.thinking).toEqual({ type: 'enabled' })
      expect(body).not.toHaveProperty('reasoning_effort')
    }
    expect(body.messages).toEqual([{ role: 'user', content: expect.stringContaining('已读原稿') }])
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('applies the forced choice restriction even without thinking and leaves unrelated models alone', () => {
    const route = { provider: 'openai', model: 'claude-sonnet-5-5', reasoningEffort: 'none' as const }
    expect(buildProviderToolChoice(route, 'required')).toEqual({})
    expect(buildProviderToolChoice({ ...route, model: 'claude-sonnet-4-6' }, 'required')).toEqual({ tool_choice: 'required' })
  })
  it('does not add required tool choice to a tool-free wrap-up', async () => {
    stream(`data: ${JSON.stringify(ending('stop'))}\n\n`)
    await chatWithTools({ messages: [], tools: [], toolChoice: 'required', providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).tool_choice).toBeUndefined()
  })
  it.each(['text', 'chapter_write'])('keeps the requested effort and does not stop at the first newline (%s)', async name => {
    stream('data: ' + JSON.stringify(ending('stop')) + '\n\n')
    const tools = [{ type: 'function' as const, function: { name, description: 'test', parameters: { type: 'object' } } }]
    await chatWithTools({ messages: [], tools: name === 'text' ? [] : tools, provider: 'deepseek_YunShu',
      providerBaseUrl: 'https://yunshu.chevolink.com/v1', model: 'deepseek-flash', reasoningEffort: 'high',
      providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body.reasoning_effort).toBe('high')
    expect(body.stop).toBeUndefined()
  })
  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)('keeps DeepSeek %s reasoning and native tools without incompatible forced choice', async reasoningEffort => {
    stream(`data: ${JSON.stringify(delta('{}', true))}\n\ndata: ${JSON.stringify(ending('tool_calls'))}\n\n`)
    const tools = [{ type: 'function' as const, function: { name: 'scene_task_build', description: 'test', parameters: { type: 'object' } } }]
    const result = await chatWithTools({ messages: [], tools, toolChoice: 'required', provider: 'deepseek', model: 'deepseek-v4.1-flash-expires-on-0910', reasoningEffort, providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body.tool_choice).toBeUndefined()
    expect(body.thinking).toEqual({ type: 'enabled' })
    expect(body.reasoning_effort).toBe(reasoningEffort)
    expect(body.tools).toEqual(tools)
    expect(result.toolCalls).toHaveLength(1)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it.each([
    { provider: 'openai', model: 'deepseek-v4-pro', reasoningEffort: 'high' as const },
    { provider: 'custom', model: 'deepseek/deepseek-r1', reasoningEffort: 'none' as const },
    { provider: 'custom', model: 'deepseek-reasoner', reasoningEffort: 'none' as const },
    { provider: 'custom', model: 'alias', providerBaseUrl: 'https://api.deepseek.com/v1', reasoningEffort: 'high' as const },
  ])('protects compatible/custom DeepSeek routes: %j', input => {
    expect(buildProviderToolChoice(input, 'required')).toEqual({})
  })
  it('retains explicit non-thinking forced choice and omits unrequested choices', () => {
    const input = { provider: 'deepseek', model: 'deepseek-v4-flash', reasoningEffort: 'none' as const }
    expect(buildProviderToolChoice(input, 'required')).toEqual({ tool_choice: 'required' })
    expect(buildProviderToolChoice(input)).toEqual({})
  })
  it.each(['\n', '\r\n', '\r'])('handles %j events, interleaved comments, UTF8 and EOF without final blank line', async newline => {
    stream([`: heartbeat`, '', `data: ${JSON.stringify(delta('{"tasks":[', true))}`, '', `data: ${JSON.stringify(delta('{"goal":"审俘破线"}]}'))}`, '', `data: ${JSON.stringify(ending('tool_calls'))}`].join(newline))
    const result = await invoke()
    expect(result.toolCalls).toEqual([{ id: 'call', name: 'scene_task_build', arguments: '{"tasks":[{"goal":"审俘破线"}]}' }])
  })
  it('exposes both preview identities when a provider replaces the id at the same stream index', async () => {
    const frame = (id: string, args: string) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name: 'chapter_read', arguments: args } }] } }] })
    stream(`data: ${JSON.stringify(frame('old-preview', ''))}\n\ndata: ${JSON.stringify(frame('accepted', '{}'))}\n\ndata: ${JSON.stringify(ending('tool_calls'))}\n\n`)
    const onChunk = vi.fn()
    const result = await chatWithTools({ messages: [], tools: [], onChunk, providerApiKey: 'fake-test-key', usageLog: { userId: 'test', action: 'test' } })
    expect(onChunk.mock.calls.map(([chunk]) => chunk).filter(chunk => chunk.type === 'tool-call-start')).toEqual([
      { type: 'tool-call-start', id: 'old-preview', name: 'chapter_read' },
      { type: 'tool-call-start', id: 'accepted', name: 'chapter_read' },
    ])
    expect(result.toolCalls).toEqual([{ id: 'accepted', name: 'chapter_read', arguments: '{}' }])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('preserves length finish reason and marks partial calls unsafe to execute', async () => {
    stream(`data: ${JSON.stringify(delta('{"tasks":[', true))}\n\ndata: ${JSON.stringify(ending('length'))}\n\n`)
    const result = await invoke()
    expect(result.finishReason).toBe('length')
    expect(result.toolCalls[0].incomplete).toBe(true)
  })
  it('fails closed on corrupt event instead of silently dropping argument bytes', async () => {
    stream(`data: ${JSON.stringify(delta('{"tasks":[', true))}\n\ndata: {BROKEN}\n\ndata: [DONE]\n\n`)
    await expect(invoke()).rejects.toThrow('流式事件损坏')
  })
  it('does not treat an unconfirmed EOF as a completed tool call', async () => {
    stream(`data: ${JSON.stringify(delta('{}', true))}\n\n`)
    await expect(invoke()).rejects.toThrow('连接提前结束')
  })
  it('joins multi-line data and propagates callback errors', () => {
    const values: string[] = []
    const decoder = new SseDataDecoder(value => values.push(value))
    decoder.push('data: {\r\ndata: "x":1\r\ndata: }\r\n\r')
    decoder.push('\n')
    expect(JSON.parse(values[0])).toEqual({ x: 1 })
    expect(() => new SseDataDecoder(() => { throw new Error('consumer failed') }).push('data: {}\n\n')).toThrow('consumer failed')
  })
})

it.each([true, false])('keeps a complete SSE response only after DONE on a socket reset (%s)', async complete => {
  const data = 'data: {"choices":[{"delta":{"content":"片段"}}]}\n\n' + (complete ? 'data: [DONE]\n\ndata: {broken' : '')
  const fetcher = vi.fn(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(data)) },
    pull(controller) { controller.error(new TypeError('terminated')) },
  })))
  vi.stubGlobal('fetch', fetcher)
  if (complete) await expect(invoke()).resolves.toMatchObject({ content: '片段' })
  else await expect(invoke()).rejects.toMatchObject({ code: 'AI_PROVIDER_INCOMPLETE' })
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each(['completed','failed','missing'] as const)('requires a verified Responses terminal before DONE on reset (%s)', async status => {
  const terminal = { type:'response.' + status, response: {status, output:[], usage:{input_tokens:9,output_tokens:3}} }
  const payload = (status === 'missing' ? '' : 'data: ' + JSON.stringify(terminal) + '\n\n') + 'data: [DONE]\n\n'
  const fetcher = vi.fn(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(payload)) },
    pull(controller) { controller.error(new TypeError('terminated')) },
  })))
  vi.stubGlobal('fetch',fetcher)
  const call = chatWithTools({ messages:[{role:'user',content:'合成任务'}], provider:'custom', model:'gpt-6.1-terra',
    providerBaseUrl:'https://yunshu.chevolink.com/v1',providerApiKey:'fake-test-key',
    tools:[{type:'function',function:{name:'inspect',description:'Synthetic',parameters:{type:'object'}}}],
    usageLog:{userId:'test',action:'test'} })
  if (status === 'completed') await expect(call).resolves.toMatchObject({usage:{promptTokens:9,completionTokens:3}})
  else await expect(call).rejects.toThrow()
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://yunshu.chevolink.com/v1/responses',expect.anything())
})

it.each(['provider_failed','provider_transient','early_eof'] as const)('preserves unknown dispatch on %s without reissuing or logging payloads', async cause => {
  const requestId = '2'.repeat(23) + 'a'.repeat(16)
  const partial = {choices:[{delta:{tool_calls:[{index:0,id:'call',function:{name:'inspect',arguments:'{"private":'}}]}}]}
  const frames:unknown[] = [partial]
  if (cause === 'provider_failed') frames.push({error:{code:'invalid_request',message:'private provider payload please retry'}})
  if (cause === 'provider_transient') frames.push({error:{code:'server_error',message:'An error occurred processing your request. You can retry.'}})
  const response = new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join(''), {headers:{'x-oneapi-request-id':requestId}})
  Object.defineProperty(response, 'url', {value:'https://yunshu.chevolink.com/v1/chat/completions'})
  const fetcher = vi.fn(async () => response)
  vi.stubGlobal('fetch',fetcher)
  const warn = vi.spyOn(console,'warn').mockImplementation(()=>{})
  try {
    await expect(invoke()).rejects.toMatchObject({code:'AI_PROVIDER_INCOMPLETE'})
    expect(fetcher).toHaveBeenCalledOnce()
    const observed = warn.mock.calls.find(([tag])=>tag==='[yunshu-stream-interrupted]')
    expect(JSON.parse(String(observed?.[1]))).toMatchObject({gatewayRequestId:requestId,cause,hasToolFragments:true,terminalObserved:false})
    expect(JSON.stringify(observed)).not.toContain('private')
  } finally { warn.mockRestore() }
})

it.each([true,false])('distinguishes a controller stop from an aborted HTTP body (stop=%s)', async stop => {
  const controller = new AbortController()
  const fetcher = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
    pull(stream) {
      if (stop) controller.abort()
      stream.error(new DOMException('aborted','AbortError'))
    },
  })))
  vi.stubGlobal('fetch',fetcher)
  const call = chatWithTools({ messages:[], tools:[], signal:controller.signal, providerApiKey:'fake-test-key',
    usageLog:{userId:'test',action:'test'} })
  await expect(call).rejects.toMatchObject(stop ? {name:'AbortError'} : {code:'AI_PROVIDER_INCOMPLETE'})
  expect(fetcher).toHaveBeenCalledOnce()
})

it('allows a completed gateway body to close naturally without processing trailing events', async () => {
  const cancel = vi.fn()
  let end!: () => void
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (s:string) => controller.enqueue(new TextEncoder().encode(s))
      send('data: {"choices":[{"delta":{"content":"已完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
      end = () => { send('data: {"choices":[{"delta":{"content":"忽略尾部"}}]}\n\n'); controller.close() }
    }, cancel,
  })
  const fetcher = vi.fn(async () => new Response(body))
  vi.stubGlobal('fetch', fetcher)
  const result = await chatWithTools({messages:[{role:'user',content:'合成任务'}],tools:[],providerApiKey:'fixture',
    usageLog:{userId:'test',action:'agentLoopTurn',modelTier:'custom'}})
  expect(result.content).toBe('已完成')
  expect(cancel).not.toHaveBeenCalled()
  end()
  await vi.waitFor(()=>expect(body.locked).toBe(false))
  expect(cancel).not.toHaveBeenCalled()
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each([
  ['plan_save', 'speed'],
  ['chapter_write', 'speed'],
  ['plan_save', 'custom'],
] as const)('retains selected effort for %s on %s', async (name, tier) => {
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
    'data: {"choices":[{"delta":{"content":"合成答复"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\ndata: [DONE]\n\n'))
  vi.stubGlobal('fetch', fetcher)
  await chatWithTools({ messages: [{ role: 'user', content: '合成请求' }],
    tools: [{ type: 'function', function: { name, description: '', parameters: { type: 'object' } } }],
    model: 'deepseek-flash', provider: 'deepseek_YunShu',
    providerBaseUrl: 'https://yunshu.chevolink.com/v1', providerApiKey: 'fixture', reasoningEffort: 'high', maxOutputTokens: 8192,
    usageLog: { userId: 'test', action: 'agentLoopTurn', modelTier: tier } })
  const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(body).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'enabled' }, max_tokens: 8192 })
  expect(body.reasoning_effort).toBe('high')
})

const flashRoute = { tier: 'speed', modelName: 'deepseek-flash', reasoningEffort: 'high', contextWindowTokens: 258000 }
const defaults = { ...env, aiTextOutputLimitExplicit: false, aiTextMaxOutputTokens: 8192 }
it.each([
  ['plan', '查看大纲再写一章细纲', 'creative', 32768],
  ['write', '写第二章', 'creative', 32768],
  ['revise', '重写结尾', 'creative', 32768],
  ['review', '审查角色动机', 'review', 16384],
  ['write', '查看第26章', 'simple', 4096],
  ['write', '你好', 'simple', 4096],
  ['write', '查看第26章，分析动机', 'normal', 8192],
] as const)('sends one bounded request for %s %s', async (intent, goal, kind, expected) => {
  const work = agentWork({ intent, goals: [goal], scope: {}, writingPacing: goal === '写第二章' ? 'explicit_writing' : undefined })
  expect(work).toBe(kind)
  const budget = taskTurnBudget(work, flashRoute, taskOutputLimit(work, flashRoute, defaults), 'normal')
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
    'data: {"choices":[{"delta":{"content":"合成答复"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\ndata: [DONE]\n\n'))
  vi.stubGlobal('fetch', fetcher)
  await chatWithTools({ messages: [{ role: 'user', content: goal }], tools: [],
    model: flashRoute.modelName, provider: 'deepseek_YunShu',
    providerBaseUrl: 'https://yunshu.chevolink.com/v1', providerApiKey: 'fixture', reasoningEffort: 'high', maxOutputTokens: budget.tokens,
    usageLog: { userId: 'test', action: 'agentLoopTurn', modelTier: 'speed' } })
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({
    max_tokens: expected, reasoning_effort: 'high', thinking: { type: 'enabled' },
  })
})

it('keeps model, window, operator and frozen limits independent of turn savings', () => {
  expect(taskOutputLimit('creative', flashRoute, { ...defaults, aiTextOutputLimitExplicit: true })).toBe(8192)
  expect(taskOutputLimit('creative', { ...flashRoute, maxOutputTokens: 12000 }, defaults)).toBe(12000)
  expect(taskOutputLimit('creative', { ...flashRoute, contextWindowTokens: 32000 }, defaults)).toBe(8000)
  expect(taskOutputLimit('creative', { ...flashRoute, tier: 'custom' }, defaults)).toBe(8192)
  expect(taskOutputLimit('creative', { ...flashRoute, modelName: 'unknown' }, defaults)).toBe(8192)
  expect(taskOutputLimit('creative', { ...flashRoute, reasoningEffort: 'low' }, defaults)).toBe(8192)
  expect(taskTurnBudget('creative', flashRoute, 32768, 'brief')).toEqual({ tokens: 4096 })
  expect(taskTurnBudget('creative', flashRoute, 32768, 'repair')).toEqual({ tokens: 16384 })
  expect(taskTurnBudget('creative', flashRoute, 8192, 'cutoff')).toEqual({ tokens: 8192 })
  expect(taskTurnBudget('creative', flashRoute, 32768, 'normal')).toEqual({ tokens: 32768 })
})
