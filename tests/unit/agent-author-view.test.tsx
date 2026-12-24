// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createAgentAuthorTextStream, projectAgentAuthorMessage, projectAgentAuthorParts, projectAgentAuthorText } from '../../shared/agent-author-view.js'
import type { AgentMessagePart, AgentUIMessage, AgentStreamEvent } from '../../shared/contracts/index.js'
import { AgentMessageParts } from '../../src/features/studio/agent/components/AgentMessageParts'
import { AgentPermissionCard } from '../../src/features/studio/agent/components/AgentPermissionCard'
import { useAgentStore, readSessionMessagesCache } from '../../src/features/studio/agent/agentStore'
import { getMessageText } from '../../src/features/studio/agent/lib/panel-helpers'
import { describeToolArguments } from '../../src/features/studio/agent/tool-argument-view'
import { normalizeAgentProgressText } from '../../shared/agent-progress.js'

afterEach(() => { cleanup(); useAgentStore.getState().resetRun() })
it.each(['accepted', 'needs_input', 'unanswered', 'legacy'] as const)('distinguishes question transport from writing target acceptance: %s', state => {
  const part: AgentMessagePart = { type: 'tool-call', callId: 'question', toolName: 'ask_user', title: '等待作者决定', status: 'success',
    display: { kind: 'question', question: '从哪一章开始？', options: [],
      ...(state === 'unanswered' ? { unanswered: true } : { answer: '第一章：启程（约4000字）' }),
      ...(state === 'accepted' || state === 'needs_input' ? { scopeResolution: state } : {}) } }
  const view = render(<AgentMessageParts parts={[part]} streaming={false} runActive={false} summaryExpanded />)
  expect(view.container.textContent).not.toContain('已按默认方案继续')
  expect(view.container.textContent).not.toContain('已开始写入')
  if (state === 'accepted') expect(screen.getByText('章节目标已确认')).toBeTruthy()
  else if (state === 'needs_input') expect(screen.getByText('章节目标仍待确认，尚未开始写入')).toBeTruthy()
  else if (state === 'unanswered') expect(screen.getByText('尚未收到回答')).toBeTruthy()
  else expect(view.container.textContent).not.toMatch(/目标已确认|目标仍待确认/)
})
it('keeps internal tool selection out of author progress and shows real history lookups', () => {
  const catalog: AgentMessagePart = { type: 'tool-call', callId: 'catalog', toolName: 'execution_context_read',
    title: '推进创作', status: 'success', args: { toolNames: ['chapter_read'] } }
  const historyRead: AgentMessagePart = { ...catalog, callId: 'history', args: { operationId: 'saved-operation' } }
  expect(projectAgentAuthorParts([catalog, historyRead], false, { includePreparing: true }))
    .toEqual([{ ...historyRead, title: '查看任务记录' }])
})

it('explains scope failures without exposing internal codes in status prose', () => {
  const visible = projectAgentAuthorText('Both edits were rejected with AUTHOR_CHAPTER_SCOPE. 正文未改动。')
  expect(visible).not.toContain('AUTHOR_CHAPTER_SCOPE')
  expect(visible).toContain('章节修改范围不匹配')
  expect(visible).toContain('正文未改动')
  const inline = projectAgentAuthorText('第1章的修改本轮没能执行：`chapter_edit_range` 不在授权工具集中，正文未动。')
  expect(inline).not.toContain('chapter_edit_range')
  expect(inline).toContain('正文未动')
  const quoted = '作者引用：“Both edits were rejected with AUTHOR_CHAPTER_SCOPE.”'
  expect(projectAgentAuthorText(quoted)).toBe(quoted)
})
const raw = '调用 scene_task_build，compilationId=cmttleebg03h9wqox9lieracs。'
const manuscript = 'AnnBlue says hello_world, 12345678901234567890。她说：“调用 chapter_write。”'
const history: AgentUIMessage = { id: 'a', runId: 'r', role: 'assistant', createdAt: '2026-10-11T00:00:00Z', parts: [
  { type: 'reasoning', text: '先核对人物动机。\n\n调用 chapter_write，chapterId=cmttleebg03h9wqox9lieracs。' },
  { type: 'text', text: raw }, { type: 'text', text: manuscript },
] }

it('keeps readable plan and chapter titles while removing their internal references', () => {
  const raw = '《第十四章细纲》已存进「计划」文件夹，内容已写入 planId=cmttleebg03h9wqox9lieracs。\n\n> 「等了三天。」\n> ——《那张纸上的名字》 content@0、@1040、@774, rev 16'
  expect(projectAgentAuthorText(raw)).toBe('《第十四章细纲》已存进「计划」文件夹，内容已写入该计划。\n\n> 「等了三天。」\n> ——《那张纸上的名字》')
  const quotation = '原文：“那台机器只显示 content@0 和 planId=cmttleebg03h9wqox9lieracs。”'
  expect(projectAgentAuthorText(quotation)).toBe(quotation)
  expect(projectAgentAuthorText('《那张纸上的名字》（chapterId=cmttleebg03h9wqox9lieracs，revision=16）承接上一章。'))
    .toBe('《那张纸上的名字》承接上一章。')
})
function apply(event: Record<string, unknown>, seq: number) {
  useAgentStore.getState().applyEvent({ runId: 'r', ts: '2026-10-11T00:00:00Z', seq, ...event } as AgentStreamEvent)
}

it('hides the localized activity line on replay and copy, preserving author text and original history', () => {
  const body = '我先看看上一章停在哪儿。'
  const text = '[活动标题] 核对前章结尾\n\n' + body
  const original: AgentUIMessage = { ...history, parts: [{ type: 'text', text }] }
  useAgentStore.getState().restoreMessages([original], 'A')
  const restored = useAgentStore.getState().messages[0].parts
  expect(JSON.stringify(restored)).not.toContain('活动标题')
  expect(getMessageText(restored)).toBe(body)
  expect(getMessageText(original.parts)).toBe(body)
  expect(getMessageText(original.parts, 'user')).toBe(text)
  expect(projectAgentAuthorMessage({ ...original, role: 'user' }).parts).toEqual([{ type: 'text', text }])
})

it('projects legacy history, pagination, A -> B -> A cache and copy without touching source protocol', () => {
  const original = structuredClone(history)
  useAgentStore.getState().restoreMessages([history], 'A')
  const expected = getMessageText(projectAgentAuthorMessage(history).parts)
  expect(useAgentStore.getState().messages[0].parts[0]).toEqual({ ...history.parts[0], activity: true })
  expect(getMessageText(useAgentStore.getState().messages[0].parts)).toBe(expected)
  useAgentStore.getState().prependMessages([{ ...history, id: 'older' }])
  expect(useAgentStore.getState().messages[0].parts[0]).toEqual({ ...history.parts[0], activity: true })
  useAgentStore.getState().resetRun()
  useAgentStore.getState().restoreMessages([], 'B')
  useAgentStore.getState().resetRun()
  useAgentStore.getState().restoreMessages(readSessionMessagesCache('A')!, 'A')
  expect(getMessageText(useAgentStore.getState().messages.at(-1)!.parts)).toBe(expected)
  expect(expected).toContain(manuscript)
  expect(expected).not.toMatch(/hidden English|scene_task_build|compilationId|cmttle/)
  expect(history).toEqual(original)
  expect(getMessageText([{ type: 'text', text: raw }], 'user')).toBe(raw)
})

it('holds every streamed split before first render, then uses the same final/history/copy projection', () => {
  for (let split = 1; split < raw.length; split++) {
    useAgentStore.getState().resetRun()
    useAgentStore.setState({ runId: 'r', phase: 'running', lastSeq: 0, messages: [{ ...history, parts: [] }] })
    apply({ type: 'reasoning.delta', messageId: 'a', delta: '先核对人物动机。' }, 1)
    apply({ type: 'text.delta', messageId: 'a', delta: raw.slice(0, split) }, 2)
    expect(useAgentStore.getState().messages[0].parts).toEqual([{ type: 'reasoning', text: '先核对人物动机。', activity: true }])
    apply({ type: 'text.delta', messageId: 'a', delta: raw.slice(split) }, 3)
    expect(useAgentStore.getState().messages[0].parts).toEqual([{ type: 'reasoning', text: '先核对人物动机。', activity: true }])
    apply({ type: 'text.final', messageId: 'a', text: `${raw}\n\n${manuscript}`, asReasoning: false }, 4)
    expect(getMessageText(useAgentStore.getState().messages[0].parts)).toBe(projectAgentAuthorText(`${raw}\n\n${manuscript}`).trim())
    // Replayed sequence is ignored; reconnect cannot append a raw old fragment.
    apply({ type: 'text.delta', messageId: 'a', delta: 'compilationId' }, 3)
    expect(getMessageText(useAgentStore.getState().messages[0].parts)).not.toContain('compilationId')
  }
})

it('expands returned reasoning while preserving private tool arguments and real failure', () => {
  const tool: AgentMessagePart = { type: 'tool-call', callId: 'failure', toolName: 'future_unknown_tool', title: 'future_unknown_tool',
    status: 'failed', summary: 'HTTP Error P2002 at hidden/stack.ts:3', args: {
      chapterId: 'cmttleebg03h9wqox9lieracs', secretField: 'hidden-param', nested: { key: 'hidden-json' }, reason: '避免人物前后矛盾', content: manuscript,
    } }
  const view = render(<AgentMessageParts parts={[...history.parts, tool]} streaming={false} runActive summaryExpanded />)
  expect(view.container.textContent).not.toContain('hidden English')
  expect(view.container.querySelector('.max-h-44')).toBeNull()
  expect(screen.getByRole('button', { name: '任务进度' }).textContent).toBe('进度记录')
  fireEvent.click(screen.getByRole('button', { name: '任务进度' }))
  expect(view.container.querySelector('.max-h-44')?.textContent).toBe(history.parts[0].type === 'reasoning' ? history.parts[0].text : '')
  expect(screen.getByText('推进创作')).toBeTruthy()
  expect(screen.getByText('本次操作未完成。请核对当前成果后重试，或调整要求。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '展开工具详情' }))
  expect(screen.getByText('避免人物前后矛盾')).toBeTruthy()
  expect(screen.getByText(`${manuscript.length} 字`)).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/future_unknown_tool|hidden-param|hidden-json|secretField|P2002/)
  expect(describeToolArguments({ chapterId: 'private-id', unknown: { content: 'hidden' } })).toEqual([])
})

it('updates the actual tool in place without showing preparation as saved or assessment as applied', () => {
  useAgentStore.setState({ runId: 'r', phase: 'running', lastSeq: 0, messages: [{ ...history, parts: [] }] })
  apply({ type: 'tool.delta', messageId: 'a', callId: 'save', toolName: 'chapter_bridge_commit', title: 'raw_tool', argsChars: 10 }, 1)
  const view = render(<AgentMessageParts parts={useAgentStore.getState().messages[0].parts} streaming runActive />)
  expect(screen.getByText('准备中…')).toBeTruthy()
  expect(view.container.querySelectorAll('[data-agent-call-id="save"]')).toHaveLength(1)
  expect(view.container.querySelector('.agent-tool-progress')).not.toBeNull()
  expect(projectAgentAuthorParts(useAgentStore.getState().messages[0].parts)).toEqual([])
  expect(view.container.textContent).not.toContain('已保存')
  apply({ type: 'tool.call', messageId: 'a', callId: 'save', toolName: 'chapter_bridge_commit', title: 'raw_tool', args: {}, preparing: false }, 2)
  view.rerender(<AgentMessageParts parts={useAgentStore.getState().messages[0].parts} streaming runActive />)
  expect(screen.queryByText('准备中…')).toBeNull()
  expect(screen.getByText('执行中…')).toBeTruthy()
  expect(useAgentStore.getState().messages[0].parts.filter(part => part.type === 'tool-call')).toHaveLength(1)
})

it('uses Chinese fallback for result-only reconnect and permission rows without changing approval identity', () => {
  useAgentStore.setState({ runId: 'r', lastSeq: 0, messages: [{ ...history, parts: [] }] })
  apply({ type: 'tool.result', messageId: 'a', callId: 'unknown', toolName: 'future_unknown_tool', status: 'failed', summary: '操作中断，请重试' }, 1)
  expect(useAgentStore.getState().messages[0].parts[0]).toMatchObject({ title: '推进创作', status: 'failed', summary: '操作中断，请重试' })
  render(<AgentPermissionCard approval={{ callId: 'private-call', toolName: 'future_unknown_tool', title: 'raw_tool', args: {}, allowAlways: false, expiresAt: 'future' }} onResolve={() => {}} />)
  expect(screen.getByText('推进创作')).toBeTruthy()
  expect(screen.queryByText('raw_tool')).toBeNull()
})

it('preserves real failure status and error code while projecting live activity and error consumers', () => {
  useAgentStore.setState({ runId: 'r', phase: 'running', lastSeq: 0, workspaceActivities: [], messages: [{ ...history, parts: [] }] })
  apply({ type: 'tool.call', messageId: 'a', callId: 'write', toolName: 'chapter_write', title: 'chapter_write', args: {} }, 1)
  apply({ type: 'tool.result', messageId: 'a', callId: 'write', toolName: 'chapter_write', ok: false, summary: 'HTTP Error P2002' }, 2)
  const state = useAgentStore.getState()
  expect(state.workspaceActivities[0]).toMatchObject({ status: 'failed', summary: '本次操作未完成。请核对当前成果后重试，或调整要求。' })
  expect(state.messages[0].parts[0]).toMatchObject({ status: 'failed', title: '撰写章节' })
  apply({ type: 'error', code: 'PROVIDER_FAILURE', message: 'HTTP Error P2002', recoverable: false }, 3)
  expect(useAgentStore.getState()).toMatchObject({ phase: 'failed', errorCode: 'PROVIDER_FAILURE', errorMessage: '本次操作未完成。请核对当前成果后重试，或调整要求。' })
})

it('keeps unfinished work actionable in default collapsed history while preserving successful-operation folding', () => {
  const parts: AgentMessagePart[] = [
    { type: 'tool-call', callId: 'read', toolName: 'chapter_read', title: '', status: 'success', summary: '已核对前文' },
    { type: 'tool-call', callId: 'check', toolName: 'continuity_validate', title: '', status: 'failed', summary: '正文已保存，这次复查还未完成。请核对问题后继续。' },
    { type: 'reasoning', text: 'hidden English reasoning' },
  ]
  render(<AgentMessageParts parts={parts} streaming={false} runActive={false} blockId="b" summaryCount={2} />)
  expect(screen.getByText('查看 2 项操作')).toBeTruthy()
  expect(screen.getByText('正文已保存，这次复查还未完成。请核对问题后继续。')).toBeTruthy()
  expect(screen.queryByText('已核对前文')).toBeNull()
  expect(screen.queryByText('hidden English reasoning')).toBeNull()
})

it('retains full returned reasoning through every split, reconnect and cache', () => {
  const thinking = `先核对人物动机。\\r\\n\\n${raw}\n\n再检查情节承接。`
  for (let split = 1; split < thinking.length; split++) {
    useAgentStore.getState().resetRun()
    useAgentStore.getState().resumeRun('r', 'A')
    apply({ type: 'message.start', messageId: 'a' }, 1)
    apply({ type: 'reasoning.delta', messageId: 'a', delta: thinking.slice(0, split) }, 2)
    expect(projectAgentAuthorParts(useAgentStore.getState().messages[0].parts, true)[0]).toMatchObject({ text: thinking.slice(0, split) })
    apply({ type: 'reasoning.delta', messageId: 'a', delta: thinking.slice(split) }, 3)
    apply({ type: 'reasoning.delta', messageId: 'a', delta: '重复' }, 3)
    apply({ type: 'reasoning.delta', messageId: 'a', delta: '外部', runId: 'foreign' }, 99)
    apply({ type: 'text.final', messageId: 'a', text: '最终回复', asReasoning: false }, 4)
    expect(useAgentStore.getState().messages[0].parts[0]).toEqual({ type: 'reasoning', text: thinking, activity: true })
    expect(getMessageText(useAgentStore.getState().messages[0].parts)).toBe('最终回复')
    const view = render(<AgentMessageParts parts={useAgentStore.getState().messages[0].parts} streaming={false} runActive={false} summaryExpanded />)
    fireEvent.click(screen.getByRole('button', { name: '任务进度' }))
    expect(view.container.querySelector('.max-h-44')?.textContent).toBe(normalizeAgentProgressText(thinking))
    cleanup()
    useAgentStore.getState().resetRun()
    useAgentStore.getState().restoreMessages(readSessionMessagesCache('A')!, 'A')
    expect(useAgentStore.getState().messages[0].parts[0]).toEqual({ type: 'reasoning', text: thinking, activity: true })
  }
})

it('replaces an old stripped cache marker with authoritative server reasoning', () => {
  const stale: AgentUIMessage = { ...history, parts: [{ type: 'reasoning', text: '', activity: true }] }
  useAgentStore.getState().restoreMessages([stale], 'previous-version')
  useAgentStore.getState().resetRun()
  useAgentStore.getState().restoreMessages(readSessionMessagesCache('previous-version')!, 'previous-version')
  expect(useAgentStore.getState().messages[0].parts[0]).toMatchObject({ text: '' })
  useAgentStore.getState().restoreMessages([history], 'previous-version')
  expect(useAgentStore.getState().messages[0].parts[0]).toMatchObject(history.parts[0])
  expect(readSessionMessagesCache('previous-version')![0].parts[0]).toMatchObject(history.parts[0])
})

it('does not reinterpret narrated text or asReasoning final as actual thinking', () => {
  useAgentStore.getState().resumeRun('r', 'A')
  apply({ type: 'message.start', messageId: 'a' }, 1)
  apply({ type: 'text.final', messageId: 'a', text: '我在思考下一章。', asReasoning: true }, 2)
  expect(useAgentStore.getState().messages[0].parts).toEqual([])
  apply({ type: 'reasoning.delta', messageId: 'a', delta: '实际思考。' }, 3)
  apply({ type: 'text.final', messageId: 'a', text: '供应商汇总', asReasoning: true }, 4)
  expect(useAgentStore.getState().messages[0].parts).toEqual([{ type: 'reasoning', text: '实际思考。', activity: true }])
  expect(getMessageText(useAgentStore.getState().messages[0].parts)).toBe('')
})

it('renders neutral titles and expands historical returned reasoning', () => {
  const view = render(<AgentMessageParts parts={[{ type: 'reasoning', text: '先核对人' }]} streaming runActive />)
  expect(screen.getByText('正在梳理当前任务')).toBeTruthy()
  expect(screen.getByRole('button', { name: '任务进度' }).getAttribute('aria-expanded')).toBe('false')
  expect(view.container.querySelector('.max-h-44')).toBeNull()
  view.rerender(<AgentMessageParts parts={[{ type: 'reasoning', text: '先核对人物动机。\n\n调用 chapter_write，chapterId=private-id。' }]} streaming={false} runActive={false} summaryExpanded />)
  expect(screen.getByText('进度记录')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '任务进度' }))
  expect(view.container.querySelector('.max-h-44')?.textContent).toBe('先核对人物动机。\n\n调用 chapter_write，chapterId=private-id。')
})


it('hides reply transport cards in live preparation, execution and restored results without changing receipts', () => {
  for (const status of ['running', 'success', 'failed'] as const) {
    const receipt: AgentMessagePart = { type: 'tool-call', callId: 'reply-transport', toolName: 'task_respond', title: '答复问题',
      status, summary: '答复已核对', ...(status === 'running' ? { preparing: true } : {}) }
    const source = structuredClone(receipt)
    expect(projectAgentAuthorParts([receipt], true, { includePreparing: true })).toEqual([])
    expect(projectAgentAuthorParts([receipt])).toEqual([])
    expect(receipt).toEqual(source)
  }
  const answer = '按当前卷纲，第一卷规划二十章。'
  const view = render(<AgentMessageParts parts={[{ type: 'tool-call', callId: 'reply', toolName: 'task_respond', title: '答复问题', status: 'success', summary: '答复已核对' },
    { type: 'text', text: answer }]} streaming={false} runActive={false} summaryExpanded />)
  expect(view.container.textContent).toContain(answer)
  expect(view.container.textContent).not.toMatch(/答复问题|答复已核对/)
})

it('removes full-width DSML calls and parameters throughout the stream but keeps the report', () => {
  const report = '已核对这一章。'
  const wire = report + '\n\n<｜｜DSML｜｜calls>\n<｜｜DSML｜｜invoke name="chapter_edit_range">\n'
    + '<｜｜DSML｜｜parameter name="edits">不应显示的参数</｜｜DSML｜｜parameter>\n</｜｜DSML｜｜invoke>\n</｜｜DSML｜｜calls>'
  expect(projectAgentAuthorText(wire).trim()).toBe(report)
  expect(projectAgentAuthorText(wire.split('</')[0]).trim()).toBe(report)
  const stream = createAgentAuthorTextStream()
  const output = Array.from(wire).map(c => stream.push(c)).join('') + stream.finish()
  expect(output.trim()).toBe(report)
  expect(projectAgentAuthorText('。')).toBe('')
  expect(projectAgentAuthorText('正文。')).toBe('正文。')
})

it.each(['tool_call', 'json'])('keeps serialized %s invocations off the live, final, history and copy surfaces', lang => {
  const progress = '好的，我这就创建下一章并写入正文。'
  const body = progress + '\n\n```' + lang + '\n{"name":"chapter_create","arguments":{"title":"下一章"}}\n```'
  expect(projectAgentAuthorText(body, true)).toBe(progress)
  expect(projectAgentAuthorText(body, false)).toBe(progress)
  for (let index = 0; index <= body.length; index++) {
    const streamer = createAgentAuthorTextStream()
    const first = streamer.push(body.slice(0, index))
    const second = streamer.push(body.slice(index))
    const final = streamer.finish()
    expect(first + second + final).not.toMatch(/chapter_create|arguments|```/)
    expect((first + second + final).trim()).toBe(progress)
  }
  const original: AgentUIMessage = { ...history, parts: [{ type: 'text', text: body }] }
  useAgentStore.getState().restoreMessages([original], 'A')
  expect(getMessageText(useAgentStore.getState().messages[0].parts)).toBe(progress)
  expect(getMessageText(original.parts, 'user')).toBe(body)
  expect(original.parts).toEqual([{ type: 'text', text: body }])
})
it('preserves documented tool-call code beneath a Markdown heading in stream and saved answers', () => {
  const source = 'JSON example:\n\n## Output\n\n```tool_call\n{"name":"chapter_create","arguments":{"title":"示例"}}\n```'
  expect(projectAgentAuthorText(source)).toBe(source)
  for (let i = 0; i <= source.length; i++) {
    const stream = createAgentAuthorTextStream()
    expect(stream.push(source.slice(0, i)) + stream.push(source.slice(i)) + stream.finish()).toBe(source)
  }
})
