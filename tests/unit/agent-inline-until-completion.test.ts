import { beginTextRequest, createTextRequestTrace, recordTextRequestFailure, textRequestsFinished, withTextRequestTrace } from '../../api/lib/text-request-trace.js'
import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ chat: vi.fn(), tool: vi.fn(), authority: vi.fn(() => [] as unknown[]) }))
vi.mock('../../api/lib/ai-service.js', () => ({ chatWithTools: mocks.chat }))
vi.mock('../../api/lib/agent/loop.js', () => ({ handleToolCall: mocks.tool }))
vi.mock('../../api/lib/agent/goal-runtime.js', () => ({ buildGoalContextMessages: async () => [] }))
vi.mock('../../api/lib/agent/agents.js', () => ({
  getAgentDefinition: () => ({ title: '审阅', model: 'fixture' }), getToolsForAgent: () => [], applySessionToolPolicy: () => [],
}))
vi.mock('../../api/lib/agent2-feature-flags.js', () => ({ resolveAgent2FeatureFlags: () => ({}) }))
vi.mock('../../api/lib/agent/tool-authority.js', () => ({ intersectToolAuthority: mocks.authority, snapshotToolAuthority: () => new Map() }))
vi.mock('../../api/lib/prisma.js', async importOriginal => ({ ...await importOriginal<typeof import('../../api/lib/prisma.js')>(), prisma: {} }))
import { runSubagentInline, type SubagentInlineParams } from '../../api/lib/agent/subagent-runner.js'

const params = (signal = new AbortController().signal): SubagentInlineParams => ({
  subagentCallId: 'same-call', subtaskRunId: 'same-child', name: '子任务', role: 'quality', triggerCondition: '本章', prompt: '审阅本章', task: '原任务',
  mode: 'review', parentRunId: 'same-parent', sessionId: 'same-session', userId: 'user', novelId: 'novel', chapterId: 'chapter', messageId: 'message',
  modelRuntime: { tier: 'speed', multiplierBps: 0, provider: 'fixture', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 16000 },
  bus: { emit: vi.fn() }, toolContextBase: { userId: 'user', novelId: 'novel', runId: 'same-parent', sessionId: 'same-session', chapterId: 'chapter',
    mode: 'review', creativeFreedom: 'balanced', qualityMode: 'premium', emit: vi.fn(), signal, toolAuthority: new Map() }, sessionPolicy: null,
})
const usage = { promptTokens: 1000000, completionTokens: 100, totalTokens: 1000100 }
beforeEach(() => vi.clearAllMocks())

it.each([true, false])('never executes a textual proposal as a native child call, settled=%s', async settled => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  const fake = { content: '<tool_call>{"name":"chapter_read","arguments":{"chapterId":"fiction"}}</tool_call>',
    reasoning: '', usage, toolCalls: [], finishReason: 'stop' }
  mocks.chat.mockImplementationOnce(async input => {
    if (settled) recordTextRequestFailure(fake, { usageId: 'fake', status: 'terminal', billingKnown: true },
      JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
    return fake
  })
  if (settled) {
    mocks.chat.mockImplementationOnce(async input => {
      expect(JSON.stringify(input.messages)).not.toContain('fiction')
      expect(input.toolChoice).toBe('required')
      const prose = { ...fake, content: '已经核对完成。' }
      recordTextRequestFailure(prose, { usageId: 'claim', status: 'terminal', billingKnown: true },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return prose
    }).mockResolvedValueOnce({ ...fake, content: '', finishReason: 'tool_calls',
      toolCalls: [{ name: 'chapter_read', id: 'native', arguments: '{}' }] })
      .mockResolvedValueOnce({ ...fake, content: '核对已有资料后给出的结论。' })
    mocks.tool.mockResolvedValueOnce({ observation: '已核对', part: { status: 'success', args: {}, callId: 'native', toolName: 'chapter_read' } })
  }
  expect(await runSubagentInline(params())).toMatchObject({ ok: settled, turns: settled ? 4 : 1, toolCallCount: settled ? 1 : 0 })
  if (settled) expect(mocks.tool.mock.calls[0][0].id).toBe('native')
  else expect(mocks.tool).not.toHaveBeenCalled()
})

it.each([true, false])('never certifies a truncated child report, settled=%s', async settled => {
  const partial = { content: '尚未完成的报告前半段', reasoning: '', usage, toolCalls: [], finishReason: 'length' }
  mocks.chat.mockImplementationOnce(async input => {
    if (settled) recordTextRequestFailure(partial, { usageId: 'partial', status: 'terminal', billingKnown: true },
      JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
    return partial
  }).mockResolvedValue({ content: '已核验的完整报告', reasoning: '', usage, toolCalls: [], finishReason: 'stop' })
  const result = await runSubagentInline(params())
  expect(result).toMatchObject({ ok: settled, turns: settled ? 2 : 1 })
  expect(result.report).toContain(settled ? '已核验的完整报告' : '尚未确认')
  expect(mocks.chat).toHaveBeenCalledTimes(settled ? 2 : 1)
})

it('returns the entire explicitly continued report only once and preserves its conclusion', async () => {
  for (const content of ['一、证据与分析', '【续写报告】二、对照原稿']) {
    mocks.chat.mockImplementationOnce(async input => {
      const partial = { content, reasoning: '', usage, toolCalls: [], finishReason: 'length' }
      recordTextRequestFailure(partial, { usageId: content, status: 'terminal', billingKnown: true },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return partial
    })
  }
  mocks.chat.mockResolvedValueOnce({ content: '【续写报告】二、对照原稿\n\n三、结论', reasoning: '', usage, toolCalls: [], finishReason: 'stop' })
  expect(await runSubagentInline(params())).toMatchObject({ ok: true, turns: 3, report: '一、证据与分析\n\n二、对照原稿\n\n三、结论' })
})

it.each(['missing', 'unsettled'])('does not buy a child repair when a plain response has %s billing proof', async state => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  const prose = { content: '已经读完了。', reasoning: '', usage, toolCalls: [] }
  mocks.chat.mockResolvedValueOnce({ ...prose, content: '', toolCalls: [{ name: 'chapter_read', id: 'bad', arguments: '{' }] })
    .mockImplementationOnce(async input => {
      if (state === 'unsettled') recordTextRequestFailure(prose, { usageId: 'pending', status: 'terminal', billingKnown: false },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return prose
    })
  mocks.tool.mockResolvedValueOnce({ observation: '未执行', part: { status: 'failed', argumentRejected: true, args: null } })
  expect(await runSubagentInline(params())).toMatchObject({ ok: false, unresolvedTextRequest: true, toolCallCount: 1 })
  expect(mocks.chat).toHaveBeenCalledTimes(2)
})

it.each(['disconnect', 'invalid-call'])('retains the unsettled child request across %s without buying a correction', async state => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  const parent = createTextRequestTrace()
  mocks.chat.mockImplementationOnce(async () => {
    const { record } = beginTextRequest('pending')
    record.status = 'unknown'
    if (state === 'disconnect') throw new Error('dropped after dispatch')
    return { content: '', reasoning: '', usage, toolCalls: [{ name: 'chapter_read', id: 'bad', arguments: '{' }] }
  }).mockResolvedValue({ content: '已经读完了。', reasoning: '', usage, toolCalls: [] })
  mocks.tool.mockResolvedValue({ observation: '未执行', part: { status: 'failed', argumentRejected: true, args: null } })
  const result = await withTextRequestTrace(parent, () => runSubagentInline(params()))
  expect(result).toMatchObject({ ok: false, unresolvedTextRequest: true })
  expect(mocks.chat).toHaveBeenCalledTimes(1)
  expect(parent.records).toHaveLength(1)
  expect(textRequestsFinished(parent)).toBe(false)
})

it('propagates uncertainty of a nested analysis and never continues the batch or model', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('quality_analyze')])
  mocks.chat.mockResolvedValueOnce({ content: '', reasoning: '', usage,
    toolCalls: ['first', 'second'].map(id => ({ id, name: 'quality_analyze', arguments: '{}' })) })
  mocks.tool.mockResolvedValueOnce({ observation: '仍待核对', unresolvedTextRequest: true, part: { status: 'failed' } })
  expect(await runSubagentInline(params())).toMatchObject({ ok: false, unresolvedTextRequest: true, toolCallCount: 1 })
  expect(mocks.tool).toHaveBeenCalledTimes(1)
  expect(mocks.chat).toHaveBeenCalledTimes(1)
})

it('retains the rejected child operation across a settled reasoning cutoff and a false completion claim', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  const prose = { content: '已完成。', reasoning: '', usage, toolCalls: [] }
  mocks.chat.mockResolvedValueOnce({ ...prose, content: '', toolCalls: [{ id: 'read', name: 'chapter_read', arguments: '{' }] })
    .mockImplementationOnce(async input => {
      const cutoff = { ...prose, content: '', finishReason: 'length' }
      recordTextRequestFailure(cutoff, { usageId: 'cut', status: 'terminal', billingKnown: true },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return cutoff
    }).mockImplementationOnce(async input => {
      recordTextRequestFailure(prose, { usageId: 'correction', status: 'terminal', billingKnown: true },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return prose
    }).mockResolvedValue(prose)
  mocks.tool.mockResolvedValue({ observation: '未执行', part: { status: 'failed', argumentRejected: true, args: null } })
  expect(await runSubagentInline(params())).toMatchObject({ ok: false, turns: 4, toolCallCount: 1 })
})

it.each([true, false])('keeps an unsaved child draft outstanding through a read, then cutoff=%s', async cutoff => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_write'), getToolByName('chapter_read')])
  const prose = { content: '已完成。', reasoning: '', usage, toolCalls: [] }
  const call = (name: string) => ({ ...prose, content: '', toolCalls: [{ name, id: name, arguments: '{}' }] })
  mocks.chat.mockResolvedValueOnce(call('chapter_write'))
  if (!cutoff) mocks.chat.mockImplementationOnce(async input => {
    recordTextRequestFailure(prose, { usageId: 'before-read', status: 'terminal', billingKnown: true },
      JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
    return prose
  })
  mocks.chat.mockResolvedValueOnce(call('chapter_read'))
  if (cutoff) mocks.chat.mockImplementationOnce(async input => {
    const partial = { ...prose, finishReason: 'length' }
    recordTextRequestFailure(partial, { usageId: 'cut-after-read', status: 'terminal', billingKnown: true },
      JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
    return partial
  })
  mocks.chat.mockResolvedValue(prose)
  mocks.tool.mockResolvedValueOnce({ observation: '未写入', part: { status: 'failed', argumentRejected: true, args: null } })
    .mockResolvedValueOnce({ observation: '已读取', part: { status: 'success', toolName: 'chapter_read', args: {} } })
  expect(await runSubagentInline(params())).toMatchObject({ ok: false, toolCallCount: 2 })
})

it('requires a unique settled request for every child correction after a rejected draft', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_write')])
  const turn = { reasoning: '', usage, content: '', toolCalls: [{ id: 'first', name: 'chapter_write', arguments: '{}' }] }
  mocks.chat.mockResolvedValueOnce(turn)
  for (let index = 0; index < 4; index++) mocks.chat.mockImplementationOnce(async input => {
    const claim = { reasoning: '', usage, content: '已完成。', toolCalls: [] }
    recordTextRequestFailure(claim, { usageId: 'claim-' + index, status: 'terminal', billingKnown: true },
      JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
    return claim
  })
  mocks.chat.mockResolvedValueOnce({ ...turn, toolCalls: [{ id: 'saved', name: 'chapter_write', arguments: '{"content":"完整正文"}' }] })
    .mockResolvedValueOnce({ content: '已实际保存。', reasoning: '', usage, toolCalls: [] })
  mocks.tool.mockResolvedValueOnce({ observation: '未执行', part: { status: 'failed', argumentRejected: true, args: null } })
    .mockResolvedValueOnce({ observation: '已保存', part: { status: 'success', args: {} } })
  expect(await runSubagentInline(params())).toMatchObject({ ok: true, turns: 7, toolCallCount: 2 })
})

it('decodes an escaped replacement marker before deciding whether the child can submit a tail', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_write')])
  mocks.chat.mockResolvedValueOnce({ content: '', reasoning: '', usage, toolCalls: [{ id: 'tail', name: 'chapter_write',
    arguments: String.raw`{"chapterId":"chapter","writeBatchId":"replace\u003abook:2","content":"尾段","writeBatchFinal":true}` }] })
    .mockResolvedValueOnce({ content: '已保留原稿。', reasoning: '', usage, toolCalls: [] })
  await runSubagentInline(params())
  expect(mocks.tool).not.toHaveBeenCalled()
})

it('keeps one progressing child beyond old 24 turns / 16000 tokens without a budget-summary request', async () => {
  let call = 0
  mocks.chat.mockImplementation(async () => ({ content: call >= 30 ? '依据真实已保存内容完成审阅。' : '', reasoning: '', usage,
    toolCalls: call++ >= 30 ? [] : [{ id: `tool-${call}`, name: 'chapter_read', arguments: '{}' }] }))
  mocks.tool.mockImplementation(async () => ({ observation: `正文证据${call}`, part: {
    type: 'tool-call', callId: `tool-${call}`, toolName: 'chapter_read', title: '读取章节', status: 'success', args: {}, summary: '读取真实内容',
  } }))
  const result = await runSubagentInline(params())
  expect(result).toMatchObject({ ok: true, denied: false, turns: 31, toolCallCount: 30 })
  expect(result.usage.totalTokens).toBe(31 * usage.totalTokens)
  expect(mocks.chat).toHaveBeenCalledTimes(31)
  expect(mocks.chat.mock.calls.every(([request]) => request.usageLog.targetId === 'same-child' && request.usageLog.agentRunId === 'same-parent')).toBe(true)
})

it('allows a research child to correct four invalid inputs without counting them as failed research', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  let call = 0
  mocks.chat.mockImplementation(async () => ({ content: call >= 5 ? '已核对目标章节。' : '', reasoning: '', usage,
    toolCalls: call >= 5 ? [] : [{ id: 'read-' + ++call, name: 'chapter_read', arguments: JSON.stringify({ limit: call < 5 ? -call : 200 }) }] }))
  mocks.tool.mockImplementation(async () => ({ observation: call < 5 ? '字段未通过校验' : '读取成功', failureCode: call < 5 ? 'TOOL_SCHEMA_INVALID' : undefined,
    part: { type: 'tool-call', callId: 'read-' + call, toolName: 'chapter_read', title: '读取', status: call < 5 ? 'failed' : 'success',
      ...(call < 5 ? { preExecutionFailure: true, argumentRejected: true } : {}), args: {}, summary: '核对', display: undefined },
    observedChapterRange: call === 5 ? { targetId: 'chapter', start: 0, end: 200, contentHash: 'a'.repeat(64) } : undefined }))
  const result = await runSubagentInline({ ...params(), role: 'research' })
  expect(result).toMatchObject({ ok: true, turns: 6, toolCallCount: 5 })
  for (const [request] of mocks.chat.mock.calls.slice(1, 5)) {
    expect(request.toolChoice).toBe('required')
    expect(request.messages.at(-1).content).toContain('重新生成完整参数')
  }
  expect(mocks.chat.mock.calls[5][0].toolChoice).toBeUndefined()
  expect(mocks.chat.mock.calls[4][0].messages.some((m: { argumentRejected?: boolean }) => m.argumentRejected)).toBe(true)
})

it('allows a research child to correct separate invalid reads once each prior read is verified', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  let call = 0
  mocks.chat.mockImplementation(async () => ({ content: call >= 12 ? '已核对目标章节。' : '', reasoning: '', usage,
    toolCalls: call >= 12 ? [] : [{ id: 'read-' + ++call, name: 'chapter_read', arguments: JSON.stringify({ offset: Math.floor((call - 1) / 2) * 200, limit: call % 2 === 1 ? -call : 200 }) }] }))
  mocks.tool.mockImplementation(async () => ({ observation: call % 2 === 1 ? '字段未通过校验' : '读取成功', failureCode: call % 2 === 1 ? 'TOOL_SCHEMA_INVALID' : undefined,
    part: { type: 'tool-call', callId: 'read-' + call, toolName: 'chapter_read', title: '读取', status: call % 2 === 1 ? 'failed' : 'success',
      ...(call % 2 === 1 ? { preExecutionFailure: true, argumentRejected: true } : {}), args: {}, summary: '核对', display: undefined },
    observedChapterRange: call % 2 === 0 ? { targetId: 'chapter', start: (call - 2) * 100, end: call * 100, contentHash: 'a'.repeat(64) } : undefined }))
  const result = await runSubagentInline({ ...params(), role: 'research' })
  expect(result).toMatchObject({ ok: true, turns: 13, toolCallCount: 12 })
  expect(mocks.chat).toHaveBeenCalledTimes(13)
})

it.each(['A', 'B'])('does not buy endless repairs around the same cached page of %s', async target => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  let call = 0
  mocks.chat.mockImplementation(async () => {
    if (++call > 16) throw new Error('unexpected extra purchase')
    const bad = call % 2 === 1
    return { content: '', reasoning: '', usage, toolCalls: [{ id: 'read-' + call, name: 'chapter_read',
      arguments: JSON.stringify({ chapterId: bad ? 'A' : target, offset: bad ? 800 : 0, limit: bad ? -1 : 200 }) }] }
  })
  mocks.tool.mockImplementation(async () => {
    const bad = call % 2 === 1
    return { observation: bad ? '字段未通过校验' : '同一页', failureCode: bad ? 'TOOL_SCHEMA_INVALID' : undefined,
      part: { type: 'tool-call', callId: 'read-' + call, toolName: 'chapter_read', title: '读取', status: bad ? 'failed' : 'success',
        ...(bad ? { preExecutionFailure: true, argumentRejected: true } : {}), args: {}, summary: '核对' },
      observedChapterRange: bad ? undefined : { targetId: target, start: 0, end: 200, contentHash: 'a'.repeat(64) } }
  })
  const result = await runSubagentInline(params())
  expect(result.ok).toBe(false)
  expect(mocks.chat.mock.calls.length).toBeLessThan(16)
})

it('keeps a schema-checked child proposal as unexecuted when the reservation is still pending', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  mocks.chat.mockImplementationOnce(async () => {
    beginTextRequest('pending-call')
    return { content: '', reasoning: '', usage, toolCalls: [{ name: 'chapter_read', id: 'unsettled-read', arguments: '{"chapterId":"chapter","limit":200}' }] }
  })
  const result = await runSubagentInline(params())
  expect(result).toMatchObject({ ok: false, unresolvedTextRequest: true,
    extraParts: [expect.objectContaining({ type: 'tool-call', callId: 'unsettled-read', subagentCallId: 'same-call', status: 'failed',
      preExecutionFailure: true, args: expect.objectContaining({ chapterId: 'chapter', limit: 200 }) })] })
  expect(mocks.chat).toHaveBeenCalledTimes(1)
  expect(mocks.tool).not.toHaveBeenCalled()
})

it('retains a complete child report but never retries it or reports settled success before accounting', async () => {
  const content = '核对了三段描写，船到港时潮水已经退了。'
  mocks.chat.mockImplementationOnce(async () => {
    beginTextRequest('pending-report')
    return { content, reasoning: '', usage, toolCalls: [], finishReason: 'stop' }
  })
  const result = await runSubagentInline(params())
  expect(result).toMatchObject({ ok: false, unresolvedTextRequest: true, report: content })
  expect(mocks.chat).toHaveBeenCalledTimes(1)
  expect(mocks.tool).not.toHaveBeenCalled()
})

it.each([true, false])('keeps a verified sibling read and rechecks prose-only child completion (corrected %s)', async corrected => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  const read = (id: string) => ({ id, name: 'chapter_read', arguments: id === 'bad' ? '{' : '{}' })
  const prose = { content: '还没有执行。', reasoning: '', usage, toolCalls: [] }
  mocks.chat.mockResolvedValueOnce({ ...prose, content: '', toolCalls: [read('ok'), read('bad')] })
    .mockImplementationOnce(async input => {
      recordTextRequestFailure(prose, { usageId: 'correct', status: 'terminal', billingKnown: true },
        JSON.stringify(input.messages), JSON.stringify(input.tools), input.usageLog)
      return prose
    }).mockResolvedValueOnce(corrected ? { ...prose, content: '', toolCalls: [read('fixed')] } : prose)
    .mockResolvedValue({ ...prose, content: '已核对。' })
  mocks.tool.mockImplementation(async (call: { id: string }) => ({ observation: '核对章节', part: {
    type: 'tool-call', callId: call.id, toolName: 'chapter_read', title: '读取', args: {}, summary: '核对',
    ...(call.id === 'bad' ? { status: 'failed', preExecutionFailure: true, argumentRejected: true } : { status: 'success' }),
  } }))
  const result = await runSubagentInline(params())
  expect(mocks.chat.mock.calls[1][0].messages.at(-1).content).toContain('重新生成完整参数')
  expect(mocks.chat.mock.calls[2][0].toolChoice).toBe('required')
  expect(result).toMatchObject({ ok: corrected, turns: corrected ? 4 : 3, toolCallCount: corrected ? 3 : 2 })
})

it('does not turn a replayed bad call and an unexecuted prose answer into a successful child', async () => {
  const { getToolByName } = await import('../../api/lib/agent/tools/registry.js')
  mocks.authority.mockReturnValueOnce([getToolByName('chapter_read')])
  const invalid = { content: '', reasoning: '', usage, toolCalls: [{ id: 'same', name: 'chapter_read', arguments: '{' }] }
  mocks.chat.mockResolvedValueOnce(invalid).mockResolvedValueOnce(invalid)
    .mockResolvedValue({ content: '还没有执行。', reasoning: '', usage, toolCalls: [] })
  mocks.tool.mockResolvedValue({ observation: '未执行', part: { type: 'tool-call', callId: 'same', toolName: 'chapter_read',
    status: 'failed', preExecutionFailure: true, argumentRejected: true, args: null, summary: '解析失败' } })
  expect(await runSubagentInline(params())).toMatchObject({ ok: false, turns: 3, toolCallCount: 2 })
  expect(mocks.chat.mock.calls[2][0].toolChoice).toBeUndefined()
})

it('keeps the existing research report-ID-only boundary without another paid formatting call', async () => {
  let call = 0
  mocks.chat.mockImplementation(async () => ({ content: '', reasoning: '', usage,
    toolCalls: [{ id: `report-${++call}`, name: 'quality_report_get', arguments: '{}' }] }))
  mocks.tool.mockImplementation(async () => ({ observation: `新报告ID-${call}`, part: {
    type: 'tool-call', callId: `report-${call}`, toolName: 'quality_report_get', title: '读取报告', status: 'success', args: {}, summary: '同一正文',
  } }))
  const result = await runSubagentInline({ ...params(), role: 'research' })
  expect(result).toMatchObject({ ok: false, turns: 4, toolCallCount: 4 })
  expect(result.report).toContain('尚未完成')
  expect(mocks.chat).toHaveBeenCalledTimes(4)
})

it('preserves cancellation before dispatch instead of declaring completion', async () => {
  const controller = new AbortController(); controller.abort()
  await expect(runSubagentInline(params(controller.signal))).rejects.toMatchObject({ name: 'AbortError' })
  expect(mocks.chat).not.toHaveBeenCalled()
})

it.each(['continuity', 'quality', 'lore'] as const)('lets the %s reporting role finish after more than four unchanged body reads', async role => {
  let call = 0
  const body = '本章人物一直在门外等候，没有进入。', report = '核验报告：当前正文只记载门外等候，未将进入写成已经发生。'
  mocks.chat.mockImplementation(async () => {
    const current = ++call
    return { content: current > 8 ? report : '', reasoning: '', usage,
      toolCalls: current > 8 ? [] : [{ id: 'same-read-' + current, name: 'chapter_read', arguments: '{}' }] }
  })
  mocks.tool.mockImplementation(async () => ({ observation: body, part: {
    type: 'tool-call', callId: 'same-read-' + call, toolName: 'chapter_read', title: '读取章节', status: 'success', args: {}, summary: '同一已保存正文',
  } }))
  const result = await runSubagentInline({ ...params(), role })
  expect(result).toMatchObject({ ok: true, denied: false, report, turns: 9, toolCallCount: 8 })
  expect(result.usage.totalTokens).toBe(9 * usage.totalTokens)
  expect(mocks.chat).toHaveBeenCalledTimes(9)
  for (const [request] of mocks.chat.mock.calls) {
    expect(request).toMatchObject({ provider: 'fixture', reasoningEffort: 'high',
      usageLog: { targetId: 'same-child', agentRunId: 'same-parent', multiplierBps: 0 } })
    expect(request.signal).toBeInstanceOf(AbortSignal)
  }
  expect(mocks.chat.mock.calls.at(-1)![0].messages.filter((message: { role: string }) => message.role === 'tool')).toHaveLength(8)
})

it('preserves cancellation after unchanged reads beyond the former writing cutoff', async () => {
  const controller = new AbortController(); let call = 0
  mocks.chat.mockImplementation(async () => ({ content: '', reasoning: '', usage,
    toolCalls: [{ id: 'read-' + ++call, name: 'chapter_read', arguments: '{}' }] }))
  mocks.tool.mockImplementation(async () => {
    if (call === 6) controller.abort()
    return { observation: '同一正文', part: { type: 'tool-call', callId: 'read-' + call, toolName: 'chapter_read', title: '读取', status: 'success', args: {}, summary: '同一正文' } }
  })
  await expect(runSubagentInline(params(controller.signal))).rejects.toMatchObject({ name: 'AbortError' })
  expect(mocks.chat).toHaveBeenCalledTimes(6); expect(mocks.tool).toHaveBeenCalledTimes(6)
})

it('returns the actual unknown provider failure without another request or a success report', async () => {
  let call = 0
  mocks.chat.mockImplementation(async () => {
    if (++call === 7) throw Error('original provider result unknown')
    return { content: '', reasoning: '', usage, toolCalls: [{ id: 'read-' + call, name: 'chapter_read', arguments: '{}' }] }
  })
  mocks.tool.mockImplementation(async () => ({ observation: '同一正文', part: {
    type: 'tool-call', callId: 'read-' + call, toolName: 'chapter_read', title: '读取', status: 'success', args: {}, summary: '同一正文' } }))
  const result = await runSubagentInline(params())
  expect(result).toMatchObject({ ok: false, denied: false, turns: 7, toolCallCount: 6 })
  expect(result.report).toContain('original provider result unknown')
  expect(result.usage.totalTokens).toBe(6 * usage.totalTokens)
  expect(mocks.chat).toHaveBeenCalledTimes(7)
})

it('retains the actual model context window before dispatching an oversized original task', async () => {
  const input = params(); input.task = '原始任务上下文。'.repeat(20000)
  const result = await runSubagentInline(input)
  expect(result).toMatchObject({ ok: false, denied: false, toolCallCount: 0 })
  expect(result.report).toContain('上下文')
  expect(mocks.chat).not.toHaveBeenCalled(); expect(mocks.tool).not.toHaveBeenCalled()
  expect(result.usage.totalTokens).toBe(0)
})
