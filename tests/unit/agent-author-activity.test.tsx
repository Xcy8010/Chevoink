// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMessagePart, AgentStreamEventBody, AgentUIMessage } from '../../shared/contracts/index.js'
import { AuthorActivityParts, AuthorActivitySummary } from '../../src/features/studio/agent/components/AuthorActivityParts'

import { getMessageText } from '../../src/features/studio/agent/lib/panel-helpers'
import { activityAnswerText, activityReportVisibility, projectActivityGroups, type ActivityCall } from '../../src/features/studio/agent/lib/activity-groups'
import { previewPreface, useActivityPresentation, usePreparationHandoff } from '../../src/features/studio/agent/lib/use-activity-presentation'
import { isRunActive, restoreActiveRunHistory, useAgentStore } from '../../src/features/studio/agent/agentStore'

afterEach(() => { cleanup(); vi.useRealTimers() })
it('keeps the memory search visible before a silent batch of saved cards', () => {
  const search = message('dm-' + 'a'.repeat(48), [call('lookup', 'memory_search')])
  const saves = message('dm-' + 'b'.repeat(48), [call('one', 'memory_save'), call('two', 'memory_save')])
  const { byMessage } = projectActivityGroups([search, saves])
  expect(byMessage.get(search.id)?.get('lookup')?.calls.map(item => item.callId)).toEqual(['lookup'])
  expect(byMessage.get(saves.id)?.get('one')?.calls.map(item => item.callId)).toEqual(['one', 'two'])
})
it('suppresses the preparing animation while the queue provides the loading label', () => {
  const unknown = { elapsedMs: null, activeSince: null, lastSeq: 0, status: 'unknown' as const }
  const view = render(<AuthorActivitySummary active open waiting timing={unknown} />)
  expect(view.container.querySelector('.agent-processing-shimmer')).toBeNull()
  view.rerender(<AuthorActivitySummary active open timing={unknown} />)
  expect(view.container.querySelector('.agent-processing-shimmer')).toBeTruthy()
})

it('updates the inline compression status in place without displaying a tool card', () => {
  const row = (state: 'running' | 'completed') => <AuthorActivityParts parts={[{ type: 'context-compaction', state }]} messageId="compression" runActive />
  const view = render(row('running'))
  const status = screen.getByRole('status')
  expect(status.textContent).toBe('正在自动压缩上下文')
  view.rerender(row('completed'))
  expect(screen.getByRole('status')).toBe(status)
  expect(status.textContent).toBe('上下文已自动压缩')
})

const stoppedTiming = { status: 'paused' as const, elapsedMs: 800, activeSince: null, lastSeq: 5 }
const title = '风从窗台进来'
const chapters = new Map([['internal-chapter-id', { title, orderIndex: 1 }]])
const reasoning: AgentMessagePart = { type: 'reasoning', text: 'RAW_THOUGHT_ONLY。已全部修复。' }
const message = (id: string, parts: AgentMessagePart[], runId = 'r'): AgentUIMessage => ({ id, runId, role: 'assistant', createdAt: '', parts })
const call = (callId: string, toolName: string, fields: Partial<ActivityCall> = {}): ActivityCall => ({
  type: 'tool-call', callId, toolName, status: 'success', title: '内部工具',
  args: { chapterId: 'internal-chapter-id', content: 'RAW_PARAMETER_ONLY' },
  summary: '已允许 INTERNAL_FAILURE_CODE',
  ...fields,
})
const saved = (callId: string, toolName = 'chapter_write') => call(callId, toolName, {
  display: { kind: 'chapterDiff', chapterId: 'internal-chapter-id', chapterTitle: title, before: '原文。', after: '正文写好了。', appliedDirectly: true, revision: 5 },
})

function Transcript({ messages, active, awaitingApprovalCallId, liveToolReceiptIds, textRevealTargets, finishTextReveal, plainContinuationId, liveDraft, working = true }: {
  messages: AgentUIMessage[]
  active?: string
  awaitingApprovalCallId?: string
  liveToolReceiptIds?: ReadonlySet<string>
  textRevealTargets?: Record<string, string>
  finishTextReveal?: (messageId: string, text: string) => void
  liveDraft?: { runId: string; messageId: string; callId: string }
  plainContinuationId?: string
  working?: boolean
}) {
  const displayed = usePreparationHandoff(messages, active)
  const presentation = useActivityPresentation(displayed, textRevealTargets, active, awaitingApprovalCallId, liveToolReceiptIds, undefined, plainContinuationId, liveDraft)
  const projection = presentation.groups
  return <>{presentation.messages.map(item => {
    const runActive = (item.runTiming?.sourceRunId ?? item.runId) === active
    return <AuthorActivityParts key={item.id} messageId={item.id}
      parts={item.parts} groups={projection.byMessage.get(item.id)} activeGroupId={active && working ? projection.activeByRun.get(active)?.id : undefined}
      continuingGroupId={active && working ? projection.continuingByRun.get(active)?.id : undefined}
      runActive={runActive} activityChapters={chapters} awaitingApprovalCallId={awaitingApprovalCallId}
      liveToolReceiptIds={runActive ? liveToolReceiptIds : undefined}
      revealText={presentation.revealTargets?.[item.id]} onTextRevealed={finishTextReveal}
      activityMotion={presentation.motion} onVisibleTextSettled={presentation.onVisibleTextSettled}
      reportVisibility={activityReportVisibility(presentation.reports.get(item.id), runActive, awaitingApprovalCallId)} />
  })}</>
}

const goalTitle = '核对老周的出场时间'
const activity: AgentMessagePart = { type: 'activity-title', title: goalTitle }
const completed = (messages: AgentUIMessage[]) => messages.map(item => ({ ...item, completedAt: '2026-11-19T16:31:00.000Z' }))

it.each(['live-reply-location', 'dm-continued-work'])('paints the first text delta for %s while a previous report is revealing', replyId => {
  vi.useFakeTimers()
  const report = '我先核对开场和渡船位置。旧稿里还留着前一段需要检查的线索。'
  const old = message('before-question', [{ type: 'text', text: report }, saved('late-write')])
  const question: AgentUIMessage = { id: 'live-location', runId: 'r', role: 'user', createdAt: '', liveInput: true, parts: [] }
  const plainContinuationId = replyId.startsWith('dm-') ? question.id : undefined
  const view = render(<Transcript active="r" plainContinuationId={plainContinuationId} messages={[old, question, message(replyId, [reasoning])]}
    textRevealTargets={{ [old.id]: report }} />)
  expect(screen.queryByText('船停在')).toBeNull()
  const firstDelta = '船停在北岸'
  view.rerender(<Transcript active="r" plainContinuationId={plainContinuationId} messages={[old, question, message(replyId, [{ type: 'text', text: firstDelta }])]}
    textRevealTargets={{ [old.id]: report, [replyId]: firstDelta }} />)
  expect(screen.getByText(report)).toBeTruthy()
  expect(view.container.querySelector('p:has(.agent-reply-ink)')?.textContent).toBe('船停在')
})

it.each(['q', 'dm-' + 'a'.repeat(48), 'named'])('settles an answered question during the next model turn (%s)', id => {
  const prefix = id === 'named' ? [activity] : []
  const pending = call('ask', 'ask_user', { status: 'running' })
  const view = render(<Transcript active="r" messages={[message(id, [...prefix, pending])]} />)
  expect(view.container.textContent).toContain('等待你回答')
  const answered = call('ask', 'ask_user', { display: { kind: 'question', question: '保留哪条线？', options: [], answer: '保留主线' } })
  const messages = [message(id, [...prefix, answered]), message('next', [reasoning])]
  view.rerender(<Transcript active="r" messages={messages} />)
  expect(view.container.textContent).toContain('已收到作者回答')
  expect(view.container.querySelector('[data-activity-continuing]')).toBeNull()
  view.rerender(<Transcript messages={messages} />)
  expect(view.container.textContent).toContain('已收到作者回答')
})

it('keeps a read row moving during the next private turn while its details confirm the reads', () => {
  const read = message('read', [
    call('plan', 'plan_read'),
    call('chapter', 'chapter_read'),
  ])
  const nextTurn = message('next-turn', [reasoning])
  const view = render(<Transcript active="r" messages={[read, nextTurn]} />)
  const step = screen.getByRole('button', { name: '核对创作资料' })
  expect(step.querySelector('[data-activity-continuing].agent-processing-shimmer')).toBeTruthy()
  expect(step.querySelector('[data-activity-running]')).toBeNull()
  fireEvent.click(step)
  expect(screen.getByText('已查看创作计划')).toBeTruthy()
  expect(screen.queryByText(/RAW_THOUGHT_ONLY/)).toBeNull()

  const reply = '我会接着核对细节。'
  view.rerender(<Transcript active="r" messages={[read, message(nextTurn.id, [reasoning, { type: 'text', text: reply }])]}
    textRevealTargets={{ [nextTurn.id]: reply }} />)
  expect(screen.getByRole('button', { name: '已查看创作资料', expanded: true })).toBe(step)
  expect(step.querySelector('.agent-processing-shimmer')).toBeNull()
  const opening = view.container.querySelector('p:has(.agent-reply-ink)')
  expect(opening?.textContent).toBe('我会接')
})

it('hands the existing review row to a preparation and clears the continuation when work stops', () => {
  const review = message('review', [call('review', 'quality_analyze')])
  const view = render(<Transcript active="r" messages={[review]} />)
  const step = screen.getByRole('button', { name: '人类感质量检查' })
  expect(step.querySelector('.agent-processing-shimmer')).toBeTruthy()
  view.rerender(<Transcript active="r" working={false} messages={[review]} />)
  expect(screen.getByRole('button', { name: '人类感质量检查完成' })).toBe(step)
  expect(step.querySelector('.agent-processing-shimmer')).toBeNull()

  const prep = message('edit', [call('edit', 'chapter_edit_range', { status: 'running', preparing: true })])
  view.rerender(<Transcript active="r" messages={[review, prep]} />)
  expect(step.querySelector('.agent-processing-shimmer')).toBeNull()
  expect(screen.getByRole('button', { name: /正在准备/ }).querySelector('.agent-processing-shimmer')).toBeTruthy()

  view.rerender(<Transcript active="next" messages={[review, message('new-run', [reasoning], 'next')]} />)
  expect(view.container.querySelector('.agent-processing-shimmer')).toBeNull()
  const failure = message('fail', [call('fail', 'quality_analyze', { status: 'failed' })])
  view.rerender(<Transcript active="r" messages={[failure]} />)
  expect(screen.getByRole('button', { name: '人类感质量检查' })).toBeTruthy()
  expect(view.container.querySelector('.agent-processing-shimmer')).toBeNull()
})

it('keeps a titled progress row in place through three overlapping tools and a later turn, then completes with the reply intact', () => {
  const first = call('search', 'project_search', { status: 'running' })
  const second = call('card', 'memory_search', { status: 'running' })
  const third = call('chapter', 'chapter_read', { status: 'running' })
  const final = { type: 'text', text: '老周在第三章首次出场。' } as const
  const asSuccess = (part: ActivityCall) => ({ ...part, status: 'success' as const })
  const view = render(<Transcript active="r" messages={[message('batch', [activity, first, second, third])]} />)
  const button = screen.getByRole('button', { name: `正在${goalTitle}` })
  fireEvent.click(button)
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(3)
  view.rerender(<Transcript active="r" messages={[message('batch', [activity, asSuccess(first), asSuccess(second), third])]} />)
  expect(screen.getByRole('button', { name: `正在${goalTitle}`, expanded: true })).toBe(button)
  const followUp = { type: 'text', text: '前三章的出场时间仍需要对照卷内日期。' } as const
  view.rerender(<Transcript active="r" messages={[
    message('batch', [activity, asSuccess(first), asSuccess(second), asSuccess(third)]),
    message('follow-up', [followUp]),
  ]} />)
  expect(screen.getByRole('button', { name: `正在${goalTitle}`, expanded: true })).toBe(button)
  expect(button.querySelector('.agent-processing-shimmer')?.textContent).toBe(`正在${goalTitle}`)
  expect(button.querySelector('[data-activity-running]')).toBeNull()
  expect(screen.queryByText(followUp.text)).toBeNull()
  const last = call('check', 'chapter_read')
  const beforeFinish = [
    message('batch', [activity, asSuccess(first), asSuccess(second), asSuccess(third)]),
    message('follow-up', [followUp, last]),
    message('answer', [final]),
  ]
  view.rerender(<Transcript active="r" messages={JSON.parse(JSON.stringify(beforeFinish))} />)
  expect(screen.getByText(followUp.text).closest('[data-activity-report]')).toBeTruthy()
  expect(screen.queryByText(final.text)).toBeNull()

  const settled = completed(beforeFinish)
  view.rerender(<Transcript messages={settled} />)
  expect(screen.getByRole('button', { name: `已${goalTitle}`, expanded: true })).toBe(button)
  expect(Array.from(view.container.querySelectorAll('[data-activity-tool]'), node => node.getAttribute('data-activity-tool')))
    .toEqual(['project_search', 'memory_search', 'chapter_read', 'chapter_read'])
  expect(button.compareDocumentPosition(screen.getByText(followUp.text)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByText(final.text)).toBeTruthy()
  expect(button.querySelector('.agent-processing-shimmer')).toBeNull()
  expect(activityAnswerText(settled.at(-1)!.parts)).toBe(final.text)
  view.rerender(<Transcript key="refreshed" messages={JSON.parse(JSON.stringify(settled))} />)
  const restored = screen.getByRole('button', { name: `已${goalTitle}`, expanded: false })
  expect(screen.queryByText(followUp.text)).toBeNull()
  expect(screen.getByText(final.text)).toBeTruthy()
  fireEvent.click(restored)
  expect(screen.getByText(followUp.text).closest('[data-activity-report]')).toBeTruthy()
})

it('collapses only a corrected independent review with the same chapter and permissions', () => {
  const args = { chapterId: 'a', compilationId: 'a', readOnly: true }
  const failed = call('wrong', 'quality_analyze', { status: 'failed', summary: '质量检查未执行', args })
  const report = call('fixed', 'quality_analyze', { args: { chapterId: 'a', readOnly: true } })
  const rows = (first: ActivityCall, last: ActivityCall) => completed([message('review', [first, last])])
  const view = render(<Transcript messages={rows(failed, report)} />)
  fireEvent.click(screen.getByRole('button', { name: '人类感质量检查完成' }))
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
  expect(failed.args).toEqual({ chapterId: 'a', compilationId: 'a', readOnly: true })
  const skipped = { ...report, summary: '质量检查跳过空正文' }
  view.rerender(<Transcript messages={rows(failed, skipped)} />)
  expect(view.container.textContent).not.toMatch(/复查完成|未完成/)
  expect(projectActivityGroups(rows(failed, skipped)).byMessage.get('review')?.get('wrong')?.unfinished).toBe(true)
  for (const first of [
    { ...failed, args: { ...args, compilationId: 'real' } },
    { ...failed, args: { ...args, chapterId: 'b', compilationId: 'b' } },
    { ...failed, args: { ...args, readOnly: false } },
    { ...failed, reviewOutcome: 'provider_unresolved' as const },
    { ...failed, reviewedChapter: { chapterId: 'a', revision: 2 } },
  ]) {
    expect(projectActivityGroups(rows(first, report)).byMessage.get('review')?.get('wrong')?.unfinished).toBe(true)
  }
})

it('keeps a failed review in details until an actual current-version report exists for the same target', () => {
  const chapterId = 'internal-chapter-id'
  const review = (callId: string, id: string, revision: number, status: ActivityCall['status'] = 'success') => call(callId, 'continuity_validate', {
    status, args: { chapterId: id }, reviewedChapter: { chapterId: id, revision },
    ...(status === 'success' ? { reviewOutcome: 'decision_required' as const,
      display: { kind: 'storyCompiler' as const, phase: 'repair' as const, title: '章节衔接复查', detail: '发现一处矛盾', items: ['需要核对原文'], errorCount: 1 } } : {}),
  })
  const failed = review('failed', chapterId, 4, 'failed')
  const unrelated = review('other', 'other-chapter', 5)
  const row = (calls: ActivityCall[]) => completed([message('review', [activity, failed, ...calls]), message('reply', [{ type: 'text', text: '出场时间仍有一处待核。' }])])
  const view = render(<Transcript active="r" messages={[message('review', [activity, failed, unrelated])]} />)
  expect(screen.getByRole('button', { name: `正在${goalTitle}` })).toBeTruthy()
  expect(screen.queryByText('章节衔接复查未完成')).toBeNull()
  view.rerender(<Transcript messages={row([unrelated])} />)
  const button = screen.getByRole('button', { name: goalTitle })
  expect(screen.getByText('出场时间仍有一处待核。')).toBeTruthy()
  fireEvent.click(button)
  expect(screen.getAllByText('章节衔接复查')).toHaveLength(2)
  expect(view.container.textContent).not.toContain('未完成')
  view.rerender(<Transcript messages={row([unrelated, review('retry', chapterId, 4)])} />)
  expect(screen.getByRole('button', { name: `已${goalTitle}`, expanded: true })).toBe(button)
  const currentDraft = call('current', 'chapter_read', { display: { kind: 'chapterRef', chapterId, title, wordCount: 300, revision: 5 } })
  view.rerender(<Transcript messages={row([unrelated, review('retry', chapterId, 4), currentDraft])} />)
  expect(screen.getByRole('button', { name: goalTitle, expanded: true })).toBe(button)
  view.rerender(<Transcript messages={row([unrelated, review('retry', chapterId, 4), saved('revision')])} />)
  expect(screen.getByRole('button', { name: goalTitle, expanded: true })).toBe(button)
  expect(screen.getAllByRole('region', { name: '章节衔接报告' }).some(card => within(card).queryByText('修改前的记录'))).toBe(true)
  const recovered = row([unrelated, review('retry', chapterId, 4), saved('revision'), review('verify', chapterId, 5)])
  view.rerender(<Transcript messages={recovered} />)
  expect(screen.getByRole('button', { name: `已${goalTitle}`, expanded: true })).toBe(button)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(4)
  expect(screen.getAllByRole('region', { name: '章节衔接报告' })).toHaveLength(3)
  expect(recovered[0].parts).toContainEqual(expect.objectContaining({ callId: 'failed', status: 'failed' }))
})

it.each([
  ['memory_save', { memoryId: 'old-zhou', section: '当前处境', content: '合成处境' },
    { memoryId: 'old-zhou', section: '关键经历', content: '合成经历' }],
  ['chapter_edit_range', { chapterId: 'internal-chapter-id', oldText: '原文第一处。', newText: '改写第一处。' },
    { chapterId: 'internal-chapter-id', oldText: '原文第二处。', newText: '改写第二处。' }],
  ['continuity_validate', { chapterId: 'internal-chapter-id', focus: '出场时间' },
    { chapterId: 'internal-chapter-id', focus: '人物是否知道这封信' }],
] as const)('keeps a failed %s step unresolved after another successful step at the same object', (toolName, first, other) => {
  const failed = call('failed', toolName, { status: 'failed', args: first })
  const unrelated = call('unrelated', toolName, { args: other })
  const finished = (calls: ActivityCall[]) => completed([message('batch', [activity, ...calls])])
  const view = render(<Transcript messages={finished([failed, unrelated])} />)
  const row = screen.getByRole('button', { name: goalTitle })
  fireEvent.click(row)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(2)
  const sameInput = Object.fromEntries(Object.entries(first).reverse())
  view.rerender(<Transcript messages={finished([failed, unrelated, call('retry', toolName, { args: sameInput })])} />)
  expect(screen.getByRole('button', { name: `已${goalTitle}`, expanded: true })).toBe(row)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(2)
  expect(projectActivityGroups(finished([failed, unrelated, call('retry', toolName, { args: sameInput })])).byMessage.get('batch')?.get('failed')?.calls).toHaveLength(3)
})

it('preserves independently running work even when a second call with the same arguments succeeds', () => {
  const running = call('pending', 'chapter_read', { status: 'running' })
  const success = { ...running, callId: 'success', status: 'success' as const }
  const records = [message('batch', [activity, running, success])]
  const view = render(<Transcript active="r" messages={records} />)
  const row = screen.getByRole('button', { name: `正在${goalTitle}` })
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(1)
  expect(projectActivityGroups(records).byMessage.get('batch')?.get('pending')?.unfinished).toBe(true)
  view.rerender(<Transcript messages={completed(records)} />)
  expect(screen.getByRole('button', { name: goalTitle })).toBe(row)
})

it('keeps separate provider call IDs reused in different turns and their own subagent details', () => {
  const first = call('call_0', 'subagent_run')
  const second = call('call_0', 'subagent_run', { status: 'running' })
  const childA = call('inner_0', 'project_search', { subagentCallId: 'call_0' })
  const childB = call('inner_0', 'memory_search', { subagentCallId: 'call_0' })
  const records = [message('one', [activity, first, childA]), message('two', [second, childB])]
  const view = render(<Transcript active="r" messages={records} />)
  const row = screen.getByRole('button', { name: `正在${goalTitle}` })
  fireEvent.click(row)
  expect(Array.from(view.container.querySelectorAll('[data-activity-tool]'), node => node.getAttribute('data-activity-tool')))
    .toEqual(['subagent_run', 'project_search', 'subagent_run', 'memory_search'])
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(1)
  const settled = completed([records[0], message('two', [{ ...second, status: 'success' }, childB])])
  view.rerender(<Transcript key="reloaded" messages={JSON.parse(JSON.stringify(settled))} />)
  fireEvent.click(screen.getByRole('button', { name: `已${goalTitle}` }))
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(4)
})

it('shows and copies the saved answer without the legacy progress header on reload', () => {
  const header = '<activity-title>交付渡口细纲</activity-title>'
  const answer = '渡口的细纲已保存。'
  const parts = [reasoning, { type: 'text' as const, text: header + '\n\n' + answer }]
  const history = completed([message('saved', [call('save', 'plan_save')]), message('answer', parts)])
  const view = render(<Transcript messages={JSON.parse(JSON.stringify(history))} />)
  expect(screen.getByText(answer)).toBeTruthy()
  expect(view.container.textContent).not.toContain('交付渡口细纲')
  expect(activityAnswerText(parts)).toBe(answer)
  expect(getMessageText(parts, 'assistant')).toBe(answer)
  expect(getMessageText(parts, 'user')).toBe(header + '\n\n' + answer)
  expect(view.container.querySelectorAll('[data-author-step]')).toHaveLength(1)
  expect(history[1].parts).toEqual([reasoning, { type: 'text', text: header + '\n\n' + answer }])
})

it('holds a split legacy header during event replay without flashing it before the body', () => {
  const store = useAgentStore.getState()
  const runId = 'old-stream'
  const base = { runId, messageId: 'reply', ts: new Date().toISOString() }
  const marker = '<activity-title>交付渡口细纲</activity-title>'
  const body = '细纲已经保存。'
  const text = () => getMessageText(useAgentStore.getState().messages.find(message => message.id === base.messageId)?.parts ?? [])
  store.beginRun(runId, '写一份细纲。', 'session')
  try {
    store.applyEvent({ ...base, type: 'message.start', role: 'assistant', seq: 1 })
    for (const [index, delta] of [marker.slice(0, 8), marker.slice(8), '\n\n'].entries()) {
      store.applyEvent({ ...base, type: 'text.delta', delta, seq: index + 2 })
      expect(text()).toBe('')
    }
    store.applyEvent({ ...base, type: 'text.delta', delta: body, seq: 5 })
    expect(text()).not.toContain('交付渡口细纲')
    store.applyEvent({ ...base, type: 'text.final', text: marker + '\n\n' + body, asReasoning: false, seq: 6 })
    expect(text()).toBe(body)
  } finally {
    store.resetRun()
  }
})

it('preserves the Markdown indentation when copying an intentional code example', () => {
  const text = '    <activity-title>示例</activity-title>\n\n下面是说明。'
  const parts: AgentMessagePart[] = [{ type: 'text', text }]
  expect(activityAnswerText(parts)).toBe(text)
  expect(getMessageText(parts)).toBe(text)
})

it('renders a literal reserved line returned as an ordinary tool-free answer', () => {
  const text = '<activity-title>保留原样 & 原文</activity-title>'
  const parts = [{ type: 'text' as const, text }]
  render(<Transcript messages={completed([message('answer', parts)])} />)
  expect(screen.getByText(text)).toBeTruthy()
  expect(activityAnswerText(parts)).toBe(text)
})

it('shows one row per reported stage and preserves the opening, details and short closing after reload', () => {
  const readTitle = { type: 'activity-title', title: '核对前章和父大纲' } as const
  const opening = { type: 'text', text: '我先核对前一章和父大纲，确认细纲该从哪里接上。' } as const
  const handoff = { type: 'text', text: '前一章停在渡口。我会把新细纲保存到原大纲下。' } as const
  const answer = { type: 'text', text: '第十章细纲已保存到原大纲下。' } as const
  const read = call('outline', 'plan_read')
  const memory = call('memory', 'memory_search', { status: 'failed' })
  const appendix = call('report', 'quality_report_get', { status: 'running' })
  const plan = call('save', 'plan_save', { status: 'running', preparing: true })
  const first = message('research', [readTitle, opening, read, memory, appendix])
  const view = render(<Transcript messages={[first]} active="r" />)
  const row = screen.getByRole('button', { name: /正在/ })
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)
  expect(screen.getByText(opening.text).compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(row)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(3)
  const checked = { ...first, parts: [readTitle, opening, read, memory, { ...appendix, status: 'success' as const }] }

  view.rerender(<Transcript messages={[checked, message('plan', [handoff])]} active="r" />)
  expect(screen.queryByText(handoff.text)).toBeNull()
  expect(row.querySelector('.agent-processing-shimmer')).toBeTruthy()
  view.rerender(<Transcript messages={[checked, message('plan', [handoff, plan])]} active="r" />)
  const second = screen.getByRole('button', { name: '正在准备 · 保存创作计划' })
  const report = screen.getByText(handoff.text)
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(2)
  expect(view.container.querySelectorAll('[data-activity-preparing], [data-activity-running]')).toHaveLength(1)
  expect(row.compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(report.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  const savedPlan = { ...plan, preparing: false, status: 'success' as const }
  const history = completed([checked, message('plan', [handoff, savedPlan]), message('answer', [answer])])
  view.rerender(<Transcript key="reload" messages={JSON.parse(JSON.stringify(history))} />)
  expect(screen.getByText(opening.text)).toBeTruthy()
  expect(screen.getByText(handoff.text)).toBeTruthy()
  expect(screen.getByText(answer.text)).toBeTruthy()
  expect(screen.getByRole('button', { name: '已完成创作计划' })).toBeTruthy()
  expect(view.container.querySelectorAll('[data-activity-preparing], [data-activity-running]')).toHaveLength(0)
  expect(activityAnswerText(history[2].parts)).toBe(answer.text)
})

it('does not release a later-stage report while a previous stage still has an actual running receipt', () => {
  const initial = call('read', 'chapter_read', { status: 'running' })
  const report = { type: 'text', text: '相关情节停在仓库门口。' } as const
  const next = message('outline', [report, call('plan', 'plan_save', { status: 'running' })])
  const view = render(<Transcript active="r" messages={[message('read', [activity, initial]), next]} />)
  expect(screen.queryByText(report.text)).toBeNull()
  expect(screen.getByRole('button', { name: `正在${goalTitle}` }).querySelector('.agent-processing-shimmer')).toBeNull()
  expect(screen.getByRole('button', { name: '正在写入创作计划' }).querySelector('.agent-processing-shimmer')).toBeTruthy()
  view.rerender(<Transcript active="r" messages={[message('read', [activity, { ...initial, status: 'success' }]), next]} />)
  const finished = screen.getByRole('button', { name: `已${goalTitle}` })
  const narrative = screen.getByText(report.text)
  const saving = screen.getByRole('button', { name: '正在写入创作计划' })
  expect(finished.compareDocumentPosition(narrative) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(narrative.compareDocumentPosition(saving) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it.each([
  { tool: 'plan_save', running: '正在写入创作计划', finished: '已完成创作计划', named: false },
  { tool: 'chapter_write', running: `正在写入《${title}》正文`, finished: `已写入《${title}》正文 · 6 字`, named: false },
  { tool: 'chapter_write', running: '正在撰写雨夜开场', finished: '已撰写雨夜开场', named: true },
])('updates the same row when a silent $tool stage follows a failed read ($named)', ({ tool, running, finished, named }) => {
  const opening = { type: 'text', text: '先核对前章，再接上雨夜。' } as const
  const final = { type: 'text', text: '雨沿着窗框流了下来，门外却有人在敲玻璃。' } as const
  const read = message('read', [opening, activity, call('read', 'chapter_read', { status: 'failed' })])
  const next = tool === 'chapter_write' ? saved('new-action') : call('new-action', tool)
  const staged = (part: ActivityCall) => message('write', named
    ? [{ type: 'activity-title', title: '撰写雨夜开场' }, part] : [part])
  const view = render(<Transcript active="r" messages={[read]} />)
  const button = screen.getByRole('button', { name: `正在${goalTitle}` })
  fireEvent.click(button)
  view.rerender(<Transcript active="r" messages={[read, staged({ ...next, status: 'running' })]} />)
  expect(screen.getByRole('button', { name: running, expanded: true })).toBe(button)
  expect(button.querySelector('svg[data-agent-tool-motion]')).toBeTruthy()
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)
  expect(view.container.querySelectorAll('.agent-processing-shimmer')).toHaveLength(1)
  expect(screen.getByText('查看章节')).toBeTruthy()
  expect(screen.getByText(opening.text)).toBeTruthy()

  const history = completed([read, staged(next), message('answer', [final])])
  view.rerender(<Transcript messages={history} />)
  expect(screen.getByRole('button', { name: finished, expanded: true })).toBe(button)
  expect(button.querySelector('svg[data-agent-tool-motion]')).toBeNull()
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(2)
  expect(screen.getByText('查看章节')).toBeTruthy()
  expect(screen.getByText(final.text)).toBeTruthy()
  view.rerender(<Transcript key="reload" messages={JSON.parse(JSON.stringify(history))} />)
  expect(screen.getByRole('button', { name: finished, expanded: false })).toBeTruthy()
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)
})

it('publishes a confirmed terminal passage once the actual calls settle and preserves it after replay', () => {
  const actual = call('read', 'chapter_read', { status: 'running' })
  const ending = { type: 'text', text: '月光被云层挡住了。她把来信折好，塞进从未开启的旧铁盒。', afterTools: true } as const
  const records = (part: ActivityCall) => [message('batch', [activity, part, ending])]
  const view = render(<Transcript active="r" messages={records(actual)} />)
  expect(screen.queryByText(ending.text)).toBeNull()
  expect(screen.getByRole('button', { name: `正在${goalTitle}` })).toBeTruthy()
  view.rerender(<Transcript active="r" messages={records({ ...actual, status: 'success' })} />)
  expect(screen.getByRole('button', { name: `已${goalTitle}` })).toBeTruthy()
  expect(screen.getByText(ending.text).closest('[data-activity-report]')).toBeNull()
  const restored = JSON.parse(JSON.stringify(records({ ...actual, status: 'failed' })))
  view.rerender(<Transcript key="cancelled" messages={restored.map((item: AgentUIMessage) => ({ ...item, runTiming: stoppedTiming }))} />)
  expect(screen.getByRole('button', { name: `已暂停${goalTitle}` })).toBeTruthy()
  expect(screen.getByText(ending.text).closest('[data-activity-report]')).toBeNull()
})

it('keeps approval and cancellation legible when a stage has a held report', () => {
  const pending = call('pending', 'chapter_read', { status: 'running' })
  const report = { type: 'text', text: '发现两个同名人物，请指定北岸或南岸的那一位。' } as const
  const records = [message('first', [activity, pending]), message('review', [report])]
  const view = render(<Transcript active="r" messages={records} />)
  expect(screen.queryByText(report.text)).toBeNull()
  view.rerender(<Transcript active="r" awaitingApprovalCallId="pending" messages={records} />)
  expect(screen.getByRole('button', { name: `等待你确认 · ${goalTitle}` })).toBeTruthy()
  expect(screen.getByText(report.text)).toBeTruthy()
  expect(view.container.querySelector('.agent-processing-shimmer')).toBeNull()
  view.rerender(<Transcript messages={records} />)
  expect(screen.getByRole('button', { name: `已暂停${goalTitle}` })).toBeTruthy()
  expect(screen.getByText(report.text)).toBeTruthy()
})

it('falls back from a saved meta title and retains an authored chapter-summary title', () => {
  const meta = { type: 'activity-title', title: '总结这一步的结果' } as const
  const chapter = { type: 'activity-title', title: '撰写章节摘要' } as const
  const running = call('read', 'chapter_read', { status: 'running' })
  const view = render(<Transcript active="r" messages={[message('first', [meta, running])]} />)
  expect(screen.queryByText(/总结这一步的结果/)).toBeNull()
  expect(screen.getByRole('button', { name: `正在查看《${title}》` })).toBeTruthy()
  view.rerender(<Transcript active="r" messages={[message('first', [chapter, running])]} />)
  expect(screen.getByRole('button', { name: '正在撰写章节摘要' })).toBeTruthy()
})

it('keeps the same activity while awaiting approval or an answer, and does not claim completion on cancellation', () => {
  const pending = call('waiting', 'chapter_read', { status: 'running' })
  const view = render(<Transcript active="r" awaitingApprovalCallId={pending.callId} messages={[message('a', [activity, pending])]} />)
  const button = screen.getByRole('button', { name: `等待你确认 · ${goalTitle}` })
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(0)
  const question = call('question', 'ask_user', { status: 'running' })
  view.rerender(<Transcript active="r" messages={[message('a', [activity, { ...pending, status: 'success' }]), message('b', [question])]} />)
  expect(screen.getByRole('button', { name: `等待你回答 · ${goalTitle}` })).toBe(button)
  view.rerender(<Transcript messages={[message('a', [activity, { ...pending, status: 'success' }]), message('b', [{ ...question, status: 'failed' }])]} />)
  expect(screen.getByRole('button', { name: `已暂停${goalTitle}` })).toBe(button)
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(0)
})

it('keeps a parent tool running when its child settles with the same provider call ID', () => {
  const store = useAgentStore.getState()
  const runId = 'nested'
  const base = { runId, messageId: 'batch', callId: 'call_0', ts: '2026-11-20T10:00:00Z' }
  try {
    store.beginRun(runId, '核对人物', 'session')
    store.applyEvent({ ...base, seq: 1, type: 'message.start', role: 'assistant' })
    store.applyEvent({ ...base, seq: 2, type: 'tool.call', toolName: 'subagent_run', title: '协作创作', args: {} })
    store.applyEvent({ ...base, seq: 3, type: 'tool.call', subagentCallId: 'call_0', toolName: 'chapter_read', title: '查看章节', args: {} })
    store.applyEvent({ ...base, seq: 4, type: 'tool.result', subagentCallId: 'call_0', toolName: 'chapter_read', ok: true, summary: '已读取' })
    const view = render(<Transcript active={runId} messages={useAgentStore.getState().messages} />)
    const row = screen.getByRole('button', { name: '正在协作创作' })
    expect(row.querySelector('.agent-processing-shimmer')).toBeTruthy()
    fireEvent.click(row)
    expect(view.container.querySelector('[data-activity-tool="chapter_read"]')?.textContent).toContain('已查看章节')
    store.applyEvent({ ...base, seq: 5, type: 'tool.result', toolName: 'subagent_run', ok: true, summary: '协作完成' })
    view.rerender(<Transcript active={runId} messages={useAgentStore.getState().messages} />)
    expect(screen.getByRole('button', { name: '协作创作' })).toBe(row)
    expect(row.querySelector('[data-activity-running]')).toBeNull()
    view.rerender(<Transcript messages={useAgentStore.getState().messages} />)
    expect(screen.getByRole('button', { name: '已协作创作' })).toBe(row)
    expect(row.querySelector('.agent-processing-shimmer')).toBeNull()
  } finally {
    store.resetRun()
  }
})

it('projects the same title and receipt after a stream disconnect and a fresh history load', () => {
  const store = useAgentStore.getState()
  const runId = 'reconnection'
  const base = { runId, messageId: 'original', ts: '2026-11-19T16:35:00.000Z' }
  try {
    store.resetRun()
    store.beginRun(runId, '核对人物', 'session')
    const apply = store.applyEvent
    act(() => {
      apply({ ...base, seq: 1, type: 'message.start', role: 'assistant' })
      apply({ ...base, seq: 2, type: 'activity.title', title: goalTitle })
      apply({ ...base, seq: 3, type: 'tool.call', callId: 'read', toolName: 'continuity_validate', title: '检查', args: { compilationId: 'draft' } })
    })
    const snapshot = JSON.parse(JSON.stringify(useAgentStore.getState().messages))
    const view = render(<Transcript active={runId} messages={snapshot} />)
    const activeRow = screen.getByRole('button', { name: `正在${goalTitle}` })
    act(() => {
      restoreActiveRunHistory(snapshot, runId, 'session')
      apply({ ...base, seq: 2, type: 'activity.title', title: goalTitle })
      apply({ ...base, seq: 3, type: 'tool.call', callId: 'read', toolName: 'continuity_validate', title: '检查', args: { compilationId: 'draft' } })
      apply({ ...base, seq: 4, type: 'tool.result', callId: 'read', toolName: 'continuity_validate', ok: true,
        summary: '连续性检查完成', durationMs: 25, reviewedChapter: { chapterId: 'internal-chapter-id', revision: 7 } })
      apply({ ...base, messageId: 'answer', seq: 5, type: 'text.final', text: '老周先收到电报。', asReasoning: false })
      apply({ ...base, seq: 6, type: 'run.finished', status: 'succeeded', artifacts: [], outputSummary: '',
        usage: { completionTokens: 10, promptTokens: 20, totalTokens: 30 } })
    })
    const history = JSON.parse(JSON.stringify(useAgentStore.getState().messages)) as AgentUIMessage[]
    view.rerender(<Transcript messages={history} />)
    expect(screen.getByRole('button', { name: `已${goalTitle}` })).toBe(activeRow)
    const parts = history.find(item => item.id === base.messageId)?.parts ?? []
    expect(parts.filter(part => part.type === 'activity-title')).toEqual([activity])
    expect(parts.filter(part => part.type === 'tool-call')).toEqual([expect.objectContaining({
      status: 'success', callId: 'read', args: { compilationId: 'draft' }, reviewedChapter: { chapterId: 'internal-chapter-id', revision: 7 },
    })])
    expect(screen.getByText('老周先收到电报。')).toBeTruthy()
  } finally {
    act(() => store.resetRun())
  }
})

it('keeps a resumed durable goal together and gives a separate request its own row even with the same title', () => {
  const runTiming = { scopeId: 'root:root-one', sourceRunId: 'resumed', elapsedMs: 120, activeSince: null, status: 'running' as const, lastSeq: 3 }
  const before = { ...message('original', [activity, call('one', 'chapter_read')], 'original-run'), runTiming }
  const continued = { ...message('continued', [call('two', 'memory_search')], 'resumed'), runTiming }
  const user = { id: 'request', runId: 'resumed', role: 'user' as const, parts: [{ type: 'text' as const, text: '现在按修改过的正文再核对一次。' }], createdAt: '', runTiming }
  const next = { ...message('next', [activity, call('three', 'project_search', { status: 'running' })], 'resumed'), runTiming }
  const view = render(<Transcript active="resumed" messages={[before, continued]} />)
  const previous = screen.getByRole('button', { name: `正在${goalTitle}` })
  fireEvent.click(previous)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(2)
  view.rerender(<Transcript active="resumed" messages={[before, continued, user, next]} />)
  expect(screen.getByRole('button', { name: `已${goalTitle}`, expanded: true })).toBe(previous)
  expect(screen.getByRole('button', { name: `正在${goalTitle}` })).not.toBe(previous)
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(2)
})

it('does not complete a resumed stage from an earlier execution or a stale message completion timestamp', () => {
  const timestamp = '2026-11-20T10:00:00Z'
  const finished = { scopeId: 'root:one', sourceRunId: 'old', status: 'finished' as const, elapsedMs: 100, activeSince: null, lastSeq: 4, completedAt: timestamp }
  const live = { ...finished, sourceRunId: 'resumed', status: 'running' as const, completedAt: null }
  const original = { ...message('one', [activity, call('read', 'chapter_read')], 'old'), runTiming: finished, completedAt: timestamp }
  const resumed = { ...message('two', [activity, call('read2', 'chapter_read')], 'resumed'), runTiming: live }
  const user = { ...message('request', [], 'resumed'), role: 'user' as const, runTiming: live }
  const view = render(<Transcript active="resumed" messages={[original, user, resumed]} />)
  const row = screen.getByRole('button', { name: `正在${goalTitle}` })
  expect(row.querySelector('.agent-processing-shimmer')).toBeTruthy()
  view.rerender(<Transcript active="resumed" messages={[{ ...original, runTiming: live }, user, resumed]} />)
  expect(screen.getByRole('button', { name: `正在${goalTitle}` })).toBe(row)
})

it('upgrades one focused disclosure from preparation to persisted write, without showing thought or parameters', () => {
  const preview = call('write', 'chapter_write', { status: 'running', preparing: true, args: null })
  const view = render(<Transcript active="r" messages={[message('a', [reasoning, preview])]} />)
  const toggle = screen.getByRole('button', { name: '正在准备 · 撰写章节' })
  toggle.focus()
  fireEvent.click(toggle)
  view.rerender(<Transcript active="r" messages={[message('a', [reasoning, { ...preview, progressChars: 215 }])]} />)
  expect(screen.getByRole('button', { name: /正在写入.*正文/, expanded: true })).toBe(toggle)
  expect(screen.queryByText('正在思考')).toBeNull()
  view.rerender(<Transcript active="r" messages={[message('a', [reasoning, call('write', 'chapter_write', { status: 'running' })])]} />)
  expect(screen.getByRole('button', { name: `正在写入《${title}》正文`, expanded: true })).toBe(toggle)
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(1)
  view.rerender(<Transcript messages={[message('a', [reasoning, saved('write')])]} />)
  expect(screen.getByRole('button', { name: `已写入《${title}》正文 · 6 字`, expanded: true })).toBe(toggle)
  expect(document.activeElement).toBe(toggle)
  expect(view.container.querySelector('[data-activity-running]')).toBeNull()
  expect(screen.getByRole('button', { name: '查看修改' })).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/RAW_THOUGHT_ONLY|RAW_PARAMETER_ONLY|internal-chapter-id|已允许|INTERNAL_FAILURE_CODE|r5/)
})

it('retains the painted preparation and current prose through the tombstone, final and admission', () => {
  const text = { type: 'text', text: '最后保存细纲。' } as const
  const prep = call('save-plan', 'plan_save', { preparing: true, status: 'running' })
  const frame = (...parts: AgentMessagePart[]) => <Transcript active="r" messages={[message('save', parts)]} />
  const view = render(frame(text, prep))
  const row = screen.getByRole('button', { name: /正在准备/ })
  row.focus()
  view.rerender(frame(text))
  view.rerender(frame({ ...text }))
  expect(screen.getByRole('button', { name: /正在准备/ })).toBe(row)
  const corrected = { ...text, text: '最后保存第二版细纲。' }
  view.rerender(frame(corrected))
  expect(screen.getByText(corrected.text)).toBeTruthy()
  expect(screen.getByRole('button', { name: /正在准备/ })).toBe(row)
  view.rerender(frame(corrected, { ...prep, preparing: false }))
  expect(screen.getByRole('button', { name: '正在写入创作计划' })).toBe(row)
  expect(document.activeElement).toBe(row)
})

it('inks a changed working label in place and keeps its animation across parameter-only updates', () => {
  const receipt = new Set([JSON.stringify(['work', null, 'save'])])
  const renderStatus = (title: string, progressChars: number) =>
    <Transcript active="r" liveToolReceiptIds={receipt} messages={[message('work', [
      { type: 'activity-title', title }, call('save', 'plan_save', { status: 'running', progressChars }),
    ])]} />
  const view = render(renderStatus('撰写章节摘要', 40))
  const row = screen.getByRole('button', { name: '正在撰写章节摘要' })
  view.rerender(renderStatus('整理创作计划', 80))
  expect(screen.getByRole('button', { name: '正在整理创作计划' })).toBe(row)
  const ink = row.querySelector<HTMLElement>('[data-activity-ink]')
  expect(ink?.textContent).toBe('正在整理创作计划')
  const letters = ink!.querySelectorAll<HTMLElement>('.agent-reply-ink')
  expect(letters).toHaveLength(8)
  expect(letters[0].style.animationDelay).toBe('0ms')
  expect(letters[1].style.animationDelay).toBe('22ms')
  fireEvent(letters[0], new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  expect(row.querySelector('[data-activity-ink]')).toBe(ink)
  view.rerender(renderStatus('整理创作计划', 120))
  expect(row.querySelector('[data-activity-ink]')).toBe(ink)
  fireEvent(letters[letters.length - 1], new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  expect(row.querySelector('[data-activity-ink]')).toBeNull()
  const running = row.querySelector('.agent-activity-label.agent-processing-shimmer')
  expect(running?.textContent).toBe('正在整理创作计划')
  view.rerender(renderStatus('整理创作计划', 160))
  expect(row.querySelector('.agent-processing-shimmer')).toBe(running)
  expect(row.querySelector('[data-activity-ink]')).toBeNull()
})

it('keeps the visible progress row when a single event retires several parameter streams', () => {
  const report = { type: 'text', text: '继续保存细纲。' } as const
  const save = call('save', 'plan_save', { preparing: true, status: 'running' })
  const read = call('read', 'chapter_read', { preparing: true, status: 'running' })
  const frame = (...parts: AgentMessagePart[]) => <Transcript active="r" messages={[message('work', [report, ...parts])]} />
  const view = render(frame(save))
  const row = screen.getByRole('button', { name: /正在准备/ })
  row.focus()
  view.rerender(frame({ ...save, progressChars: 900 }, read))
  expect(screen.getByRole('button', { name: /正在准备/ })).toBe(row)
  view.rerender(frame())
  expect(screen.getByRole('button', { name: /正在准备/ })).toBe(row)
  view.rerender(frame({ ...save, preparing: false }))
  expect(screen.getByRole('button', { name: '正在写入创作计划' })).toBe(row)
  expect(document.activeElement).toBe(row)
  view.rerender(<Transcript messages={[message('work', [report])]} />)
  expect(view.container.querySelector('.agent-activity-step')).toBeNull()
})

it('preserves the live disclosure across separate preparation, execution and author report events', () => {
  vi.useFakeTimers()
  const store = useAgentStore.getState()
  const runId = 'historical-activity-stream'
  const base = { runId, ts: '2026-11-19T16:35:00.000Z' }
  let seq = 0
  const current = () => {
    const state = useAgentStore.getState()
    return <Transcript active={isRunActive(state.phase) ? runId : undefined}
      messages={state.messages.filter(item => item.runId === runId)} liveToolReceiptIds={new Set([JSON.stringify(['read', null, 'chapter']), JSON.stringify(['save', null, 'plan'])])} />
  }
  try {
    act(() => { store.resetRun(); store.beginRun(runId, '看前一章，再写好细纲。', 'historical-activity-session') })
    const view = render(current())
    const receive = (event: AgentStreamEventBody) => {
      act(() => store.applyEvent({ ...base, seq: ++seq, ...event }))
      view.rerender(current())
    }
    receive({ type: 'message.start', messageId: 'read', role: 'assistant' })
    receive({ type: 'text.delta', messageId: 'read', delta: '先看上一章留下的线索。' })
    receive({ type: 'activity.title', messageId: 'read', title: goalTitle })
    receive({ type: 'tool.call', messageId: 'read', callId: 'chapter', toolName: 'chapter_read', title: '查看章节', args: { chapterId: 'internal-chapter-id' } })
    const toggle = screen.getByRole('button', { name: `正在${goalTitle}` })
    toggle.focus()
    fireEvent.click(toggle)
    receive({ type: 'tool.result', messageId: 'read', callId: 'chapter', toolName: 'chapter_read',
      summary: '已查看章节', ok: true, durationMs: 21,
      display: { kind: 'chapterRef', chapterId: 'internal-chapter-id', title, wordCount: 100 } })
    receive({ type: 'message.start', messageId: 'save', role: 'assistant' })
    receive({ type: 'tool.delta', messageId: 'save', callId: 'plan', toolName: 'plan_save', argsChars: 30 })
    expect(screen.getByRole('button', { name: '正在准备 · 保存创作计划', expanded: true })).toBe(toggle)
    expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)

    receive({ type: 'tool.preparation.end', messageId: 'save', callIds: ['plan'] })
    act(() => vi.advanceTimersByTime(150))
    expect(screen.getByRole('button', { name: '正在准备 · 保存创作计划', expanded: true })).toBe(toggle)
    expect(useAgentStore.getState().messages.find(item => item.id === 'save')?.parts).toEqual([])
    receive({ type: 'tool.call', messageId: 'save', callId: 'plan', toolName: 'plan_save', title: '保存计划', args: { title: '合成细纲' } })
    expect(screen.getByRole('button', { name: '正在写入创作计划', expanded: true })).toBe(toggle)
    expect(document.activeElement).toBe(toggle)
    receive({ type: 'tool.result', messageId: 'save', callId: 'plan', toolName: 'plan_save',
      ok: true, summary: '计划已保存', durationMs: 18,
      display: { kind: 'planFile', artifactId: 'synthetic-plan', title: '合成细纲', content: '合成细纲正文。' } })
    expect(toggle.querySelector('[data-activity-running]')).toBeNull()
    expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(2)

    const report = '细纲已经保存。我再补记这次的线索。'
    receive({ type: 'message.start', messageId: 'report', role: 'assistant' })
    receive({ type: 'text.delta', messageId: 'report', delta: report })
    expect(screen.queryByText(report)).toBeNull()
    act(() => vi.advanceTimersByTime(1200))
    expect(screen.getByText(report)).toBeTruthy()
    receive({ type: 'tool.call', messageId: 'report', callId: 'memory', toolName: 'memory_save', title: '保存记忆', args: {} })
    expect(screen.getByRole('button', { name: '已完成创作计划', expanded: true })).toBe(toggle)
    const next = screen.getByRole('button', { name: '正在写入创作设定', expanded: false })
    expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(2)
    expect(screen.getByText(report).compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    receive({ type: 'tool.result', messageId: 'report', callId: 'memory', toolName: 'memory_save',
      ok: true, summary: '设定已保存', durationMs: 11 })
    receive({ type: 'run.finished', status: 'succeeded', artifacts: [], outputSummary: '',
      usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 } })
    expect(screen.getByRole('button', { name: '已完成创作设定' })).toBe(next)
    expect(view.container.querySelector('.agent-processing-shimmer')).toBeNull()
  } finally {
    act(() => store.resetRun())
  }
})

it('retains the original receipt without exposing a recovered attempt as an error', () => {
  const failureReceipt = '这批修改未保存，第 3 处未找到对应原文'
  const args = { chapterId: 'internal-chapter-id', oldText: '原文。', newText: '正文写好了。' }
  const failed = call('failed', 'chapter_edit_range', { status: 'failed', args, summary: failureReceipt })
  const view = render(<Transcript messages={[message('a', [failed])]} />)
  const toggle = screen.getByRole('button', { name: '已暂停修改章节内容' })
  fireEvent.click(toggle)
  view.rerender(<Transcript messages={[message('a', [failed]), message('b', [reasoning, { ...saved('retry', 'chapter_edit_range'), args }])]} />)
  const group = view.container.querySelector('[data-author-activity]')!
  expect(within(group as HTMLElement).getByRole('button', { name: '已完成修改', expanded: true })).toBe(toggle)
  expect(within(group as HTMLElement).queryByText(failureReceipt)).toBeNull()
  expect(group.textContent).not.toMatch(/已允许|INTERNAL_FAILURE_CODE/)
  expect(group.querySelectorAll('[data-activity-tool="chapter_edit_range"]')).toHaveLength(1)
  expect(failed.summary).toBe(failureReceipt)
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)
})

it('keeps all 49 independent receipts through replay even when they modify the same chapter', () => {
  const actions = [
    ...Array.from({ length: 12 }, (_, i) => call(`read-${i}`, i < 6 ? 'chapter_read' : 'project_search')),
    ...Array.from({ length: 12 }, (_, i) => saved(`write-${i}`)),
    ...Array.from({ length: 12 }, (_, i) => call(`review-${i}`, i < 6 ? 'quality_analyze' : 'continuity_validate')),
    ...Array.from({ length: 13 }, (_, i) => saved(`edit-${i}`, 'chapter_edit_range')),
  ]
  const reports = new Map([
    [24, '初稿写好了。我现在核对人物前后的行动。'],
    [30, '行动顺序已经对齐。我再检查前章留下的线索。'],
    [36, '确认有一处线索提前交代了。我把它移回原来的位置。'],
  ])
  const messages = actions.map((part, i) => message(`m${i}`, reports.has(i)
    ? [{ type: 'text', text: reports.get(i)! }, reasoning, part] : [reasoning, part]))
  const replayed = [{ ...messages[0], parts: [...messages[0].parts, { ...actions[0], status: 'running' as const, preparing: true }] }, ...messages.slice(1)]
  const view = render(<Transcript messages={messages} />)
  const summary = () => Array.from(view.container.querySelectorAll('[data-author-activity] > button'), button => button.textContent)
  expect(summary()).toHaveLength(5)
  expect(screen.getByText('初稿写好了。我现在核对人物前后的行动。')).toBeTruthy()
  const before = summary()
  view.rerender(<Transcript key="reopen" messages={replayed} />)
  expect(summary()).toEqual(before)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(0)
  view.container.querySelectorAll('[data-author-activity] > button').forEach(button => fireEvent.click(button))
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(49)
  expect(view.container.querySelectorAll('[data-activity-tool="chapter_write"]')).toHaveLength(12)
  expect(view.container.querySelector('[data-activity-write-progress]')).toBeNull()
  const projection = projectActivityGroups(replayed)
  const projectedGroups = new Set([...projection.byMessage.values()].flatMap(groups => [...groups.values()]))
  expect([...projectedGroups].flatMap(group => group.calls.map(call => call.callId))).toEqual(actions.map(call => call.callId))
  expect(view.container.textContent).not.toMatch(/RAW_THOUGHT_ONLY|RAW_PARAMETER_ONLY|internal-chapter-id|已允许|INTERNAL_FAILURE_CODE/)
})

it('groups different targets and separates public progress and task ownership with one active animation', () => {
  const a = call('a', 'chapter_read', { status: 'running', args: { chapterId: 'chapter-a' } })
  const b = call('b', 'chapter_read', { status: 'running', args: { chapterId: 'chapter-b' } })
  const messages = (first: ActivityCall, second: ActivityCall) => [
    message('a', [first, second]), message('b', [{ type: 'text', text: '这段已看完。' }, call('c', 'chapter_read')]),
    message('c', [call('a', 'chapter_read')], 'another-run'),
  ]
  const view = render(<Transcript active="r" messages={messages(a, b)} />)
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(3)
  const toggle = screen.getByRole('button', { name: '正在核对前文' })
  fireEvent.click(toggle)
  expect(toggle.closest('[data-author-activity]')?.querySelectorAll('[data-activity-tool="chapter_read"]')).toHaveLength(2)
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(1)
  view.rerender(<Transcript messages={messages({ ...a, status: 'failed' }, { ...b, status: 'success' })} />)
  expect(screen.getByRole('button', { name: '核对前文', expanded: true })).toBe(toggle)
})

it('folds related reads in order and starts a fresh group after an update or unrelated tool', () => {
  const first = call('outline', 'plan_read', { args: { planId: 'outline' } })
  const second = call('chapter-plan', 'plan_read', { args: { planId: 'detail' } })
  const skill = call('craft-skill', 'skill_load')
  const chapter = call('previous', 'chapter_read')
  const structure = call('structure', 'structure_outline')
  const setting = call('setting', 'story_charter_get')
  const last = call('later-plan', 'plan_read')
  const save = call('save', 'plan_save')
  const next = call('after-save', 'plan_read')
  const projection = projectActivityGroups([
    message('first', [first]), message('second', [reasoning, second]),
    message('skill', [skill, chapter, structure, setting]),
    message('last', [{ type: 'text', text: '资料已核对。' }, last]),
    message('save', [{ type: 'text', text: '大纲里已有对应章节，我会把新细纲存进去。' }, save]),
    message('recheck', [{ type: 'text', text: '细纲已保存，我再核对它的位置。' }, next]),
  ])
  const group = projection.byMessage.get('first')?.get(first.callId)
  expect(group?.calls.map(part => part.callId)).toEqual(['outline', 'chapter-plan', 'craft-skill', 'previous', 'structure', 'setting'])
  expect(projection.byMessage.get('second')?.get(second.callId)).toBe(group)
  expect(projection.byMessage.get('skill')?.get(skill.callId)).toBe(group)
  expect(group?.readLabel).toBe('查看创作资料')
  expect(projection.byMessage.get('last')?.get(last.callId)?.calls.map(part => part.callId)).toEqual([last.callId])
  expect(projection.byMessage.get('save')?.get(save.callId)?.calls.map(part => part.callId)).toEqual([save.callId])
  expect(projection.byMessage.get('recheck')?.get(next.callId)?.calls.map(part => part.callId)).toEqual([next.callId])
})

it('shows one parameter preview and uses actual call events to advance the visible step', () => {
  const preview = (id: string, name: string) => call(id, name, { status: 'running', preparing: true, args: null })
  const plan = preview('plan', 'plan_read')
  const chapter = preview('read', 'chapter_read')
  const next = preview('save', 'plan_save')
  const recent = new Set([JSON.stringify(['batch', null, plan.callId]), JSON.stringify(['batch', null, chapter.callId])])
  const timeline = (...parts: ActivityCall[]) => <Transcript active="r" messages={[message('batch', parts)]} liveToolReceiptIds={recent} />
  const view = render(timeline(plan, chapter, next))
  const toggle = screen.getByRole('button', { name: '正在准备 · 查看创作资料' })
  const ink = () => toggle.querySelector('[data-activity-ink]')!
  const preparingInk = ink()
  expect(preparingInk).toBeTruthy()
  toggle.focus()
  fireEvent.click(toggle)
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)
  expect(view.container.querySelectorAll('[data-activity-preparing]')).toHaveLength(1)
  expect(view.container.querySelector('[data-activity-running]')).toBeNull()
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
  view.rerender(timeline({ ...plan, preparing: false }, chapter, next))
  expect(screen.getByRole('button', { name: '正在查看创作资料', expanded: true })).toBe(toggle)
  const readingInk = ink()
  expect(readingInk).not.toBe(preparingInk)
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(1)
  expect(view.container.querySelector('[data-activity-preparing]')).toBeNull()
  view.rerender(timeline({ ...plan, status: 'success', preparing: false }, { ...chapter, preparing: false }, next))
  expect(view.container.querySelectorAll('[data-author-activity]')).toHaveLength(1)
  expect(Array.from(view.container.querySelectorAll('[data-activity-tool]'), node => node.getAttribute('data-activity-tool')))
    .toEqual(['plan_read', 'chapter_read'])
  expect(screen.getByRole('button', { name: '正在查看章节', expanded: true })).toBe(toggle)
  expect(document.activeElement).toBe(toggle)
  expect(ink()).not.toBe(readingInk)
  const writing = ink()
  expect(writing.textContent).toBe('正在查看章节')
  expect(writing.querySelectorAll('.agent-reply-ink')).toHaveLength(6)
  // React 18 listens for the WebKit event in DOMs without AnimationEvent.
  const endEvent = 'AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd'
  fireEvent(writing, new Event(endEvent, { bubbles: true }))
  expect(ink()).toBeNull()
  expect(toggle.contains(writing)).toBe(true)
  expect(writing.textContent).toBe('正在查看章节')
  expect(writing.childNodes).toHaveLength(1)
  expect(writing.querySelector('.agent-reply-ink')).toBeNull()
  expect(screen.getByRole('button', { name: '正在查看章节', expanded: true })).toBe(toggle)
})

it('keeps a single ink pass when a different tool uses the same visible label', () => {
  const row = (name: string) => <AuthorActivityParts messageId="tools" runActive
    parts={[call(name, name, { status: 'running', args: {} })]}
    liveToolReceiptIds={new Set([JSON.stringify(['tools', null, name])])} />
  const view = render(row('chapter_read'))
  const step = screen.getByRole('button', { name: '正在核对前文' })
  const first = step.querySelector('[data-activity-ink]')
  expect(first).toBeTruthy()
  view.rerender(row('project_search'))
  expect(screen.getByRole('button', { name: '正在核对前文' })).toBe(step)
  const second = step.querySelector('[data-activity-ink]')
  expect(second).toBeTruthy()
  expect(second).toBe(first)
  view.rerender(row('project_search'))
  expect(step.querySelector('[data-activity-ink]')).toBe(second)
  fireEvent(second!.lastElementChild!, new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  expect(step.querySelector('[data-activity-ink]')).toBeNull()
  view.rerender(row('chapter_read'))
  expect(step.querySelector('[data-activity-ink]')).toBeNull()
})

it.each(['opening', 'following-turn'])('finishes the opening ink before showing the next tool in %s', toolMessageId => {
  vi.useFakeTimers()
  const store = useAgentStore.getState()
  store.resetRun()
  store.beginRun('r', '核对上一章', 'session')
  const base = { runId: 'r', messageId: 'opening', ts: '2026-11-19T16:35:00.000Z' }
  const opening = '我先核对渡口一节的出场人物，再确认信件从哪里转交。'
  function LiveTranscript() {
    const { messages, phase, liveToolReceiptIds, textRevealTargets, finishTextReveal } = useAgentStore()
    return <Transcript messages={messages.filter(item => item.role === 'assistant')} active={isRunActive(phase) ? base.runId : undefined}
      liveToolReceiptIds={liveToolReceiptIds} textRevealTargets={textRevealTargets} finishTextReveal={finishTextReveal} />
  }
  try {
    const view = render(<LiveTranscript />)
    act(() => {
      store.applyEvent({ ...base, seq: 1, type: 'message.start', role: 'assistant' })
      store.applyEvent({ ...base, seq: 2, type: 'text.final', text: opening, asReasoning: false })
      store.applyEvent({ ...base, messageId: toolMessageId, seq: 3, type: 'tool.delta', callId: 'call_0', toolName: 'chapter_read', argsChars: 4 })
    })
    expect(screen.queryByRole('button')).toBeNull()
    const paragraph = view.container.querySelector('p')!
    const firstFrame = paragraph.textContent!
    expect(firstFrame).toBe(opening.slice(0, 3))
    act(() => vi.advanceTimersByTime(48))
    expect(paragraph.textContent!.length).toBeGreaterThan(firstFrame.length)
    expect(paragraph.textContent!.length).toBeLessThan(opening.length)
    act(() => {
      store.applyEvent({ ...base, messageId: toolMessageId, seq: 4, type: 'tool.call', callId: 'call_0', toolName: 'chapter_read', title: '读取', args: {} })
      store.applyEvent({ ...base, messageId: toolMessageId, seq: 5, type: 'tool.result', callId: 'call_0', toolName: 'chapter_read', ok: true, summary: '已读取' })
    })
    expect(screen.queryByRole('button')).toBeNull()
    expect(paragraph.textContent).not.toBe(opening)
    act(() => vi.advanceTimersByTime(600))
    expect(paragraph.textContent).toBe(opening)
    expect(screen.queryByRole('button')).toBeNull()
    act(() => vi.advanceTimersByTime(200)) // Let the last visible glyphs settle.
    expect(screen.getByRole('button', { name: '核对前文' })).toBeTruthy()
    expect(screen.getByText(opening)).toBe(paragraph)
    expect(useAgentStore.getState().textRevealTargets).toEqual({})
  } finally {
    act(() => store.resetRun())
  }
})

it.each([false, true])('finishes each concurrent tool label before the next label and both reports (split messages: %s)', split => {
  vi.useFakeTimers()
  const read = call('read', 'chapter_read', { status: 'running' })
  const save = call('save', 'plan_save', { status: 'running' })
  const report = '已经核实了渡口证词，接下来整理人物时间线。'
  const reply = '细纲已经整理好，可以逐章阅读。'
  const nextId = split ? 'second' : 'first'
  const live = new Set([JSON.stringify(['first', null, 'read']), JSON.stringify([nextId, null, 'save'])])
  const timeline = (readPart: ActivityCall, savePart: ActivityCall, done = false) => {
    const records = split ? [message('first', [readPart]), message(nextId, [savePart])] : [message('first', [readPart, savePart])]
    if (done) records.push(message('report', [{ type: 'text', text: report }]), message('answer', [{ type: 'text', text: reply }]))
    return <Transcript messages={done ? completed(records) : records} active={done ? undefined : 'r'}
      liveToolReceiptIds={live} textRevealTargets={done ? { report, answer: reply } : undefined} />
  }
  const view = render(timeline(read, save))
  const movingRows = () => view.container.querySelectorAll('button:has([data-activity-ink],.agent-processing-shimmer,[data-agent-tool-motion])')
  const finishInk = () => {
    const ink = view.container.querySelector('[data-activity-ink]')
    expect(ink).toBeTruthy()
    fireEvent(ink!, new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  }
  expect(view.container.querySelectorAll('.agent-activity-step')).toHaveLength(1)
  expect(movingRows()).toHaveLength(1)
  finishInk()
  const second = screen.getByRole('button', { name: '正在写入创作计划' })
  expect(movingRows()).toHaveLength(1)
  expect(movingRows()[0]).toBe(second)
  view.rerender(timeline({ ...read, status: 'success' }, save))
  expect(screen.getByRole('button', { name: '正在写入创作计划' })).toBe(second)
  expect(movingRows()).toHaveLength(1)
  view.rerender(timeline({ ...read, status: 'success' }, { ...save, status: 'success' }, true))
  expect(view.container.querySelector('p')).toBeNull()
  finishInk()
  expect(movingRows()).toHaveLength(0)
  expect(view.container.querySelectorAll('p')).toHaveLength(1)
  act(() => vi.advanceTimersByTime(600))
  expect(view.container.querySelector('p')!.textContent).toBe(report)
  expect(view.container.querySelectorAll('p')).toHaveLength(1)
  act(() => vi.advanceTimersByTime(200))
  expect(view.container.querySelectorAll('p')).toHaveLength(2)
  expect(view.container.querySelectorAll('p')[1].textContent).toBe(reply.slice(0, 3))
  expect(view.container.querySelectorAll('p')[0].querySelector('.agent-reply-ink')).toBeNull()
  act(() => vi.advanceTimersByTime(800))
  expect(view.container.querySelectorAll('p')[1].textContent).toBe(reply)
})

it('releases the preview slot when the withdrawn tool never starts', () => {
  vi.useFakeTimers()
  const preview = call('read', 'chapter_read', { preparing: true, status: 'running' })
  const timeline = (parts: AgentMessagePart[]) => <Transcript active="r" messages={[message('first', parts)]} />
  const view = render(timeline([preview]))
  const row = view.container.querySelector('.agent-activity-step')
  expect(row).toBeTruthy()
  view.rerender(timeline([]))
  expect(view.container.querySelector('.agent-activity-step')).toBe(row)
  act(() => vi.advanceTimersByTime(1500))
  expect(view.container.querySelector('.agent-activity-step')).toBe(row)
  view.rerender(<Transcript messages={[message('first', [])]} />)
  expect(view.container.querySelector('.agent-activity-step')).toBeNull()
})

it.each([true, false])('paints restored prose before the tool icon, including across the replay cursor (new receipt %s)', newReceipt => {
  vi.useFakeTimers()
  const prose = { type: 'text', text: '已核对合成场景。' } as const
  const save = call('save', 'plan_save', { status: 'running' })
  const live = new Set(newReceipt ? [JSON.stringify(['next', null, 'save'])] : [])
  const view = render(<Transcript active="r" messages={[message('next', [prose, save])]} liveToolReceiptIds={live} />)
  expect(view.container.querySelector('p')?.textContent).toBe(prose.text)
  expect(view.container.querySelector('.agent-activity-step')).toBeNull()
  act(() => vi.advanceTimersByTime(40))
  expect(screen.getByRole('button', { name: '正在写入创作计划' })).toBeTruthy()
})

it('keeps a visible later tool mounted when an earlier live receipt finishes', () => {
  const read = call('read', 'chapter_read', { status: 'running' })
  const save = call('save', 'plan_save', { status: 'running' })
  const live = new Set([JSON.stringify(['first', null, 'read'])])
  const timeline = (part: ActivityCall, showSave: boolean) => <Transcript active="r" liveToolReceiptIds={live}
    messages={[message('first', [part]), ...(showSave ? [message('second', [save])] : [])]} />
  const view = render(timeline(read, false))
  const ink = view.container.querySelector('[data-activity-ink]')!
  fireEvent(ink, new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  view.rerender(timeline(read, true))
  const later = screen.getByRole('button', { name: '正在写入创作计划' })
  view.rerender(timeline({ ...read, status: 'success' }, true))
  expect(screen.getByRole('button', { name: '正在写入创作计划' })).toBe(later)
})

it.each(['hidden', 'reduced'])('flushes live tool ink and the final reply immediately when %s', mode => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(mode === 'hidden' ? 'hidden' : 'visible')
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: mode === 'reduced' && query.includes('prefers-reduced-motion'),
    addEventListener: () => undefined, removeEventListener: () => undefined,
  }))
  try {
    const reply = '卷纲已经保存。'
    const tools = message('tools', [call('a', 'chapter_read'), call('b', 'plan_save')])
    const records = completed([tools, message('answer', [{ type: 'text', text: reply }])])
    const recent = new Set([JSON.stringify(['tools', null, 'a']), JSON.stringify(['tools', null, 'b'])])
    const view = render(<Transcript messages={records} textRevealTargets={{ answer: reply }} liveToolReceiptIds={recent} />)
    expect(view.container.querySelectorAll('.agent-activity-step')).toHaveLength(2)
    expect(screen.getByText(reply)).toBeTruthy()
    expect(view.container.querySelector('[data-activity-ink],.agent-reply-ink,.agent-processing-shimmer')).toBeNull()
  } finally {
    visibility.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('animates new receipts only in their own message even when a replayed receipt has the same provider ID', () => {
  const sharedId = 'call_0'
  const old = { ...message('old', [call(sharedId, 'chapter_read')]), goalId: 'previous-goal' }
  const fresh = { ...message('fresh', [activity, call(sharedId, 'memory_search', { status: 'running' })]), goalId: 'new-goal' }
  const messages = [old, fresh]
  const recent = new Set([JSON.stringify([fresh.id, null, sharedId])])
  const view = render(<Transcript active="r" messages={messages} liveToolReceiptIds={recent} />)
  expect(screen.getByRole('button', { name: /已查看/ }).querySelector('[data-activity-ink]')).toBeNull()
  expect(screen.getByRole('button', { name: `正在${goalTitle}` }).querySelector('[data-activity-ink]')).toBeTruthy()
  view.rerender(<Transcript key="restored" active="r" messages={JSON.parse(JSON.stringify(messages))} />)
  expect(view.container.querySelector('[data-activity-ink]')).toBeNull()
})

it('reveals an answer after an untitled tool settles, including a terminal history refresh during the reveal', () => {
  vi.useFakeTimers()
  const store = useAgentStore.getState()
  store.resetRun()
  store.beginRun('r', '核对章节', 'session')
  const base = { runId: 'r', ts: '2026-11-24T00:00:00.000Z' }
  const report = '上一章的线索已经核对。'.repeat(48)
  function LiveTranscript() {
    const state = useAgentStore()
    return <Transcript messages={state.messages.filter(item => item.role === 'assistant')} active={isRunActive(state.phase) ? 'r' : undefined}
      textRevealTargets={state.textRevealTargets} finishTextReveal={state.finishTextReveal} />
  }
  try {
    const view = render(<LiveTranscript />)
    act(() => {
      store.applyEvent({ ...base, seq: 1, messageId: 'read', type: 'tool.call', callId: 'c', toolName: 'chapter_read', title: '读前文', args: {} })
      store.applyEvent({ ...base, seq: 2, messageId: 'read', type: 'tool.result', callId: 'c', toolName: 'chapter_read', ok: true, summary: '已读' })
      store.applyEvent({ ...base, seq: 3, messageId: 'answer', type: 'text.delta', delta: report.slice(0, 100) })
    })
    const row = screen.getByRole('button', { name: '已核对前文' })
    act(() => vi.advanceTimersByTime(48))
    const first = view.container.querySelector('p')!.textContent!
    expect(first.length).toBeGreaterThan(0)
    expect(report.startsWith(first)).toBe(true)
    act(() => {
      const history = useAgentStore.getState().messages.map(item => item.id === 'answer' ? message('answer', [{ type: 'text', text: report }]) : item)
      store.restoreMessages(history, 'session', null, undefined, 'r')
    })
    expect(view.container.querySelector('p')!.textContent).toBe(first)
    act(() => vi.advanceTimersByTime(160))
    const next = view.container.querySelector('p')!.textContent!
    expect(next.length).toBeGreaterThan(first.length)
    expect(next.length).toBeLessThan(report.length / 2)
    act(() => vi.advanceTimersByTime(2000))
    expect(view.container.querySelector('p')?.textContent).toBe(report)
    act(() => vi.advanceTimersByTime(200))
    expect(screen.getByText(report)).toBeTruthy()
    expect(useAgentStore.getState().textRevealTargets).toEqual({})
    expect(screen.getByRole('button', { name: '已核对前文' })).toBe(row)
  } finally {
    act(() => store.resetRun())
  }
})

it('animates a held handoff as soon as the next real stage makes it visible', () => {
  vi.useFakeTimers()
  const read = message('read', [activity, call('read', 'chapter_read')])
  const prose = { type: 'text', text: '上一章停在渡口。新细纲从没拆开的信接起。' } as const
  const textRevealTargets = { next: prose.text }
  const finishTextReveal = vi.fn()
  const timeline = (parts: AgentMessagePart[]) => <Transcript active="r" messages={[read, message('next', parts)]}
    textRevealTargets={textRevealTargets} finishTextReveal={finishTextReveal} />
  const view = render(timeline([prose]))
  act(() => vi.advanceTimersByTime(400))
  expect(view.container.querySelector('p')).toBeNull()
  expect(finishTextReveal).not.toHaveBeenCalled()

  view.rerender(timeline([prose, call('plan', 'plan_save', { status: 'running' })]))
  const report = view.container.querySelector('p')!
  expect(screen.queryByRole('button', { name: '正在写入创作计划' })).toBeNull()
  expect(report.textContent).toBe(prose.text.slice(0, 3))
  expect(report.querySelector('.agent-reply-ink')).toBeTruthy()
  act(() => vi.advanceTimersByTime(48))
  expect(report.textContent!.length).toBeGreaterThan(3)
  expect(report.textContent).not.toBe(prose.text)
  act(() => vi.advanceTimersByTime(600))
  expect(report.textContent).toBe(prose.text)
  expect(screen.queryByRole('button', { name: '正在写入创作计划' })).toBeNull()
  act(() => vi.advanceTimersByTime(200))
  const saving = screen.getByRole('button', { name: '正在写入创作计划' })
  expect(report.compareDocumentPosition(saving) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(finishTextReveal).toHaveBeenCalledWith('next', prose.text)
})

it('preserves two chapter receipts through parallel reads, a silent gap and interrupted replay', () => {
  const chapterDirectory = new Map([['a', { title: '渡口', orderIndex: 1 }], ['b', { title: '灯火', orderIndex: 2 }]])
  const read = (id: string, status: ActivityCall['status']) => call(id, 'chapter_read', { args: { chapterId: id }, status })
  const frame = (first: ActivityCall['status'], second: ActivityCall['status'], live = true) => {
    const parts = [read('a', first), read('b', second)]
    const projection = projectActivityGroups([message('m', parts)])
    return <AuthorActivityParts parts={parts} messageId="m" groups={projection.byMessage.get('m')}
      activeGroupId={live ? projection.activeByRun.get('r')?.id : undefined} runActive={live} activityChapters={chapterDirectory} />
  }
  const view = render(frame('running', 'running'))
  const row = screen.getByRole('button', { name: '正在查看《灯火》' })
  fireEvent.click(row)
  view.rerender(frame('running', 'success'))
  expect(screen.getByRole('button', { name: '正在查看《渡口》', expanded: true })).toBe(row)
  expect(screen.queryByText('正在处理')).toBeNull()
  view.rerender(frame('success', 'success'))
  expect(screen.getByRole('button', { name: '已查看 2 章正文', expanded: true })).toBe(row)
  expect(screen.getByText('已查看《渡口》')).toBeTruthy()
  expect(screen.getByText('已查看《灯火》')).toBeTruthy()
  expect(row.querySelector('.agent-processing-shimmer')).toBeNull()
  expect(view.container.textContent).not.toMatch(/正在处理|•••/)
  view.rerender(frame('failed', 'success', false))
  expect(screen.getByRole('button', { name: '已暂停核对前文', expanded: true })).toBe(row)
  expect(screen.queryByText('正在处理')).toBeNull()
})

it('keeps the settled goal and its details while the run continues without a new step', () => {
  const ending = { type: 'text', text: '信件送抵了渡口。', afterTools: true } as const
  const parts = [activity, call('read', 'chapter_read'), ending]
  const groups = projectActivityGroups([message('batch', parts)]).byMessage.get('batch')
  const view = render(<AuthorActivityParts parts={parts} messageId="batch" groups={groups} runActive activityChapters={chapters} />)
  const row = screen.getByRole('button', { name: `已${goalTitle}` })
  expect(row.querySelector('.agent-processing-shimmer')).toBeNull()
  expect(view.container.textContent).not.toMatch(/正在处理|•••/)
  fireEvent.click(row)
  expect(screen.getByText(`已查看《${title}》`)).toBeTruthy()
  view.rerender(<AuthorActivityParts parts={parts} messageId="batch" groups={groups} runActive={false} activityChapters={chapters} />)
  expect(screen.getByRole('button', { name: `已${goalTitle}`, expanded: true })).toBe(row)
  expect(row.querySelector('.agent-processing-shimmer')).toBeNull()
  expect(screen.getByText(ending.text)).toBeTruthy()
})

it('folds creation settings and the cover workflow while keeping the live row and ordered receipts', () => {
  const setup = [
    call('charter', 'story_charter_get'),
    call('style', 'style_profile_get', { status: 'failed' }),
    call('voice', 'character_voice_get', { status: 'running' }),
  ]
  const cover = call('prompt', 'cover_prompt_set', { display: { kind: 'markdown', markdown: '合成封面提示词。' } })
  const generate = call('generate', 'cover_generate', { status: 'running' })
  const messages = (settings: ActivityCall[], picture: ActivityCall) => [
    message('settings', settings),
    message('prompt', [cover]),
    message('cover', [{ type: 'text', text: '用刚保存的构图生成候选。' }, picture]),
  ]
  const view = render(<Transcript active="r" messages={messages(setup, generate)} />)
  const settingsRow = screen.getByRole('button', { name: '正在查看创作设定', exact: true })
  const coverRow = screen.getByRole('button', { name: '正在制作封面', exact: true })
  fireEvent.click(settingsRow)
  fireEvent.click(coverRow)
  expect(view.container.querySelectorAll('[data-activity-running]')).toHaveLength(2)
  expect(screen.queryByText('核对记忆冲突')).toBeNull()
  expect(screen.getByText('查看文风画像')).toBeTruthy()
  expect(screen.getByText('正在查看人物声口')).toBeTruthy()
  expect(screen.getByText('合成封面提示词。')).toBeTruthy()
  const image = { ...generate, status: 'success' as const, display: { kind: 'coverImages' as const, images: [{ id: 'fixture', url: '/images/fixture.png' }] } }
  view.rerender(<Transcript messages={messages(setup.map(item => item.status === 'running' ? { ...item, status: 'success' } : item), image)} />)
  expect(screen.getByRole('button', { name: '查看创作设定', expanded: true })).toBe(settingsRow)
  expect(screen.getByRole('button', { name: '已制作封面', expanded: true })).toBe(coverRow)
  expect(Array.from(view.container.querySelectorAll('[data-activity-tool]'), el => el.getAttribute('data-activity-tool')))
    .toEqual(['story_charter_get', 'style_profile_get', 'character_voice_get', 'cover_prompt_set', 'cover_generate'])
})

it('combines writing and appending on one chapter but separates a different chapter', () => {
  const projection = projectActivityGroups([message('a', [
    saved('write'), saved('append', 'chapter_append'), call('other', 'chapter_write', { args: { chapterId: 'other-chapter' } }),
  ])]).byMessage.get('a')
  expect(projection?.get('write')?.calls.map(item => item.callId)).toEqual(['write', 'append'])
  expect(projection?.get('other')?.calls.map(item => item.callId)).toEqual(['other'])
})

it.each([false, true])('shows readable chapter preparation rather than serialized plans and volume context (active=%s)', active => {
  const plan = '冻结提纲（计划意图，不是前文既成事实；场景与正文落实细纲，不能遗漏或违背父大纲）：\n'
    + JSON.stringify({ outline: { title: '全书大纲', content: '# RAW_PLAN_BODY', planHash: 'RAW_PLAN_HASH' },
      detail: { title: '第三章细纲', content: 'RAW_DETAIL_BODY' } })
  const volume = '已记录的卷安排：' + JSON.stringify({ kind: 'continue', reason: '保持原卷' }) + '；卷上下文：'
    + JSON.stringify({ volumeTitle: '第一卷', previousChapter: { orderIndex: 2, title: '第二章 半页', ending: 'RAW_PREVIOUS_BODY' },
      plans: [{ id: 'RAW_PLAN_ID', title: '另一份卷计划', content: '# RAW_VOLUME_PLAN\n下一行' }] }) + '。按作者要求和真实剧情决定后续工具。'
  const prepare = call('prepare', 'story_compiler_prepare', {
    summary: '准备第 3 章写作', display: { kind: 'storyCompiler', phase: 'prepare', title: '准备章节写作',
      detail: '第 3 章 · 平衡', items: [plan, volume, '连续时空：黄昏 · 渡口', '无已记录开放钩子'] },
  })
  render(<Transcript active={active ? 'r' : undefined} messages={[message('prepared', [prepare])]} />)
  fireEvent.click(screen.getByRole('button', { name: active ? '准备章节' : '已准备章节' }))
  expect(screen.queryByText('卷安排：接续《第一卷》')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '展开章节准备详情' }))
  expect(screen.getByText('参考提纲：《全书大纲》、《第三章细纲》')).toBeTruthy()
  expect(screen.getByText('卷安排：接续《第一卷》')).toBeTruthy()
  expect(screen.getByText('承接前文：第 2 章《半页》')).toBeTruthy()
  expect(screen.getByText('承接时空：黄昏 · 渡口')).toBeTruthy()
  expect(screen.queryByText(/RAW_|卷上下文|冻结提纲|无已记录开放钩子/)).toBeNull()
  expect(prepare.display).toMatchObject({ items: [plan, volume, '连续时空：黄昏 · 渡口', '无已记录开放钩子'] })
})

it('names review types, groups matching checks, and keeps optional details inside the report', () => {
  const continuity = call('continuity', 'continuity_validate', { display: {
    kind: 'storyCompiler', phase: 'check', title: '章节衔接复查', detail: '已检查', items: ['检查项仍可展开'], errorCount: 2, warningCount: 3,
  } })
  const quality = call('quality', 'quality_analyze', { display: {
    kind: 'qualityReport', reportId: 'PRIVATE_REVIEW', chapterId: 'internal-chapter-id', chapterRevision: 2,
    status: 'passed', repairRound: 0,
    findings: [{ id: 'advice', signal: 'wording', label: '人物表达', severity: 'advisory',
      evidence: '合成片段。', explanation: '可收紧语气。', suggestion: '精简。', disposition: 'pending' }],
  } })
  const pending = { ...quality, callId: 'quality-pending', status: 'running' as const, display: undefined }
  const view = render(<Transcript active="r" messages={[
    message('a', [continuity]), message('b', [{ ...continuity, callId: 'continuity-again' }, quality]), message('c', [pending]),
  ]} />)
  expect(screen.getByRole('button', { name: '正在进行人类感质量检查', exact: true })).toBeTruthy()
  const continuityRow = screen.getByRole('button', { name: '章节衔接复查完成', exact: true })
  fireEvent.click(continuityRow)
  expect(continuityRow.closest('[data-author-activity]')?.querySelectorAll('[data-activity-tool="continuity_validate"]')).toHaveLength(2)
  const continuityReports = screen.getAllByRole('region', { name: '章节衔接报告' })
  expect(continuityReports).toHaveLength(2)
  expect(within(continuityReports[0]).getByText('检查项仍可展开')).toBeTruthy()
  expect(within(continuityReports[0]).getByText('2 个问题 · 3 条需核对')).toBeTruthy()
  view.rerender(<Transcript messages={[
    message('a', [continuity]), message('b', [{ ...continuity, callId: 'continuity-again' }, quality]),
  ]} />)
  view.rerender(<Transcript active="r" messages={[message('b', [quality])]} />)
  expect(screen.queryByText('正在进行人类感质量检查')).toBeNull()
  const qualityRow = screen.getByRole('button', { name: '人类感质量检查完成', exact: true })
  fireEvent.click(qualityRow)
  fireEvent.click(screen.getByText('1 条建议'))
  expect(screen.getByText('人物表达')).toBeTruthy()
  expect(qualityRow.textContent).not.toMatch(/\d+\s*(?:条建议|条需关注|处待核对|错误)/)
})

it('opens one batch report with per-chapter states and independently navigable cross-chapter evidence', () => {
  const batch = call('batch', 'chapter_review_batch', { display: {
    kind: 'reviewBatch', reviewType: 'continuity', chapters: [
      { chapterId: 'internal-chapter-id', title, orderIndex: 1, revision: 3, status: 'complete', findings: [
        { id: 'wording', severity: 'advisory', label: '保留章末停顿', evidence: '她听见雨。', explanation: '', suggestion: '可保留。' },
      ] },
      { chapterId: 'other-chapter', title: '雨停以后', orderIndex: 2, revision: 2, status: 'complete', findings: [
        { id: 'ownership', severity: 'error', label: '钥匙归属', evidence: '钥匙还在她手里。', explanation: '交付动作已发生。', suggestion: '在下文沿用交付后的状态。',
          related: { chapterId: 'internal-chapter-id', title, evidence: '她把钥匙交给老陈。' } },
      ] },
      { chapterId: 'third-chapter', title: '灯下', orderIndex: 3, revision: 1, status: 'incomplete', detail: '检查超时，尚未取得报告。' },
    ],
  } })
  const messages = [message('review-batch', [batch])]
  const view = render(<Transcript messages={messages} />)
  const row = screen.getByRole('button', { name: /已暂停第 1–3 章 · 章节衔接复查 · 2 章完成/ })
  expect(row.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('钥匙归属')).toBeNull()
  fireEvent.click(row)
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('钥匙归属')).toBeTruthy()
  expect(screen.getByText('第 2 章 · 雨停以后 · 「钥匙还在她手里。」')).toBeTruthy()
  expect(screen.getByText('已暂停复查')).toBeTruthy()
  const chapterTwo = screen.getByRole('region', { name: '第 2 章 · 雨停以后' })
  fireEvent.click(within(chapterTwo).getByRole('button', { name: `${title}：她把钥匙交给老陈。` }))
  expect(useAgentStore.getState().toolNavigationRequest?.args).toEqual({ chapterId: 'internal-chapter-id', evidence: '她把钥匙交给老陈。' })
  useAgentStore.getState().clearToolNavigationRequest()

  view.rerender(<Transcript messages={[...messages, message('revised', [saved('chapter-write')])]} />)
  expect(screen.getByRole('button', { name: /1 章完成 · 1 章有新版正文/ })).toBe(row)
  expect(within(screen.getByRole('region', { name: `第 1 章 · ${title}` })).getByText('修改前 · 1 条建议')).toBeTruthy()
  expect(chapterTwo.dataset.reviewChapterStatus).toBe('complete')
  expect(within(chapterTwo).queryByText('已检查')).toBeNull()
})

it('keeps durable steps and assistant reports in order, live and after replay', () => {
  const messageId = 'dm-' + 'a'.repeat(48)
  const planTitle = '第二十一章细纲'
  const named = { type: 'activity-title', title: '拟写第二十一章细纲' } as const
  const draft = { type: 'text', text: '已核对上一章，接下来保存细纲。' } as const
  const advance = { type: 'text', text: '细纲还没有写入，先补查人物设定。' } as const
  const earlier = call('context', 'chapter_read')
  const writing = call('save', 'plan_save', { args: { title: planTitle }, status: 'running' })
  const failed = { ...writing, status: 'failed' as const }
  const read = call('memory', 'memory_search')
  const anotherRead = call('memory-2', 'memory_search')
  const show = (parts: AgentMessagePart[], active?: string) => <Transcript active={active} messages={[message(messageId, parts)]} />
  const view = render(show([named, earlier, draft, writing], 'r'))
  const tools = () => Array.from(view.container.querySelectorAll('.agent-activity-step'))
  const reading = screen.getByRole('button', { name: '已查看《风从窗台进来》 · 拟写第二十一章细纲' })
  expect(screen.getByRole('button', { name: '正在保存《第二十一章细纲》' })).toBe(tools()[1])
  expect(reading.compareDocumentPosition(screen.getByText(draft.text)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByRole('button', { name: /正在拟写/ })).toBeNull()

  view.rerender(show([named, earlier, draft, failed], 'r'))
  expect(screen.getByRole('button', { name: '保存《第二十一章细纲》' }).querySelector('.agent-processing-shimmer')).toBeNull()
  expect(projectActivityGroups([message(messageId, [named, earlier, draft, failed])]).waitingAfterFailureByRun.has('r')).toBe(true)
  const final = [named, earlier, draft, failed, advance, read, anotherRead]
  view.rerender(show(final, 'r'))
  expect(tools()).toHaveLength(3)
  expect(projectActivityGroups([message(messageId, final)]).byMessage.get(messageId)?.get(read.callId)?.calls.map(part => part.callId)).toEqual([read.callId, anotherRead.callId])
  expect(tools()[0]).toBe(reading)
  expect(tools()[1].compareDocumentPosition(screen.getByText(advance.text)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByText(advance.text).compareDocumentPosition(tools()[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(projectActivityGroups([message(messageId, final)]).waitingAfterFailureByRun.has('r')).toBe(false)
  expect(tools()[2].querySelector('[data-activity-continuing]')).toBeTruthy()
  view.rerender(show(final))
  const order = Array.from(view.container.querySelectorAll('.agent-activity-step, p')).map(node => node.textContent)
  view.rerender(<Transcript key="restored" messages={completed([message(messageId, structuredClone(final))])} />)
  expect(Array.from(view.container.querySelectorAll('.agent-activity-step, p')).map(node => node.textContent)).toEqual(order)
  expect(view.container.querySelector('[data-activity-report], .agent-processing-shimmer')).toBeNull()
  view.rerender(show([named, earlier, draft, writing]))
  expect(screen.getByRole('button', { name: '已暂停保存《第二十一章细纲》' })).toBeTruthy()
  expect(view.container.querySelector('.agent-processing-shimmer')).toBeNull()
})

it('keeps different durable tools in one mounted row through private thinking, until the next reply starts painting', () => {
  const id = 'dm-' + '1'.repeat(48)
  const opening = { type: 'text', text: '我先核对前文。' } as const
  const next = { type: 'text', text: '我已核对前文，接下来写新章。' } as const
  const last = call('context', 'execution_context_read')
  const first: AgentMessagePart[] = [opening, call('novel', 'novel_get_context'), call('read', 'chapter_read')]
  const show = (parts: AgentMessagePart[], target?: string) => <Transcript active="r" messages={[message(id, parts)]}
    textRevealTargets={target ? { [id]: target } : undefined} />
  const view = render(show([...first, { ...last, status: 'running' }]))
  const row = screen.getByRole('button')
  view.rerender(show([...first, last, reasoning]))
  expect(screen.getByRole('button')).toBe(row)
  expect(row.querySelector('[data-activity-continuing].agent-processing-shimmer')).toBeTruthy()
  fireEvent.click(row)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(3)
  view.rerender(show([...first, last, next], opening.text + next.text))
  expect(screen.getByRole('button', { expanded: true })).toBe(row)
  expect(row.querySelector('[data-activity-continuing]')).toBeNull()
  const completionInk = row.querySelector('[data-activity-ink]')
  expect(completionInk?.textContent).toMatch(/^已/)
  fireEvent.click(row)
  expect(row.querySelector('[data-activity-ink]')).toBe(completionInk)
  fireEvent(completionInk!, new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  fireEvent.click(row)
  expect(row.querySelector('[data-activity-ink]')).toBeNull()
  expect(Array.from(view.container.querySelectorAll('p')).some(p => p.textContent?.startsWith('我已核'))).toBe(true)
})

it.each(['live', 'dm-' + '1'.repeat(48)])('settles a corrected cover draft across an intervening read (%s)', id => {
  const draft = call('draft', 'cover_prompt_set', { status: 'failed', args: { prompt: '旧稿' } })
  const read = call('read', 'novel_get_context', { args: {} })
  const save = call('save', 'cover_prompt_set', { args: { prompt: '更新稿' } })
  const generated = call('generated', 'cover_generate', { display: { kind: 'coverImages', images: [{ id: 'one', url: '/one.png' }] } })
  const messages = completed([message(id, [draft, read, save, generated])])
  const view = render(<Transcript messages={messages} />)
  expect(screen.queryByRole('button', { name: /有未完成项/ })).toBeNull()
  expect(projectActivityGroups(messages).byMessage.get(id)?.get('draft')?.unfinished).toBe(false)
  view.unmount()
})

it('matches a retried bookshelf read by its exact page, even across live progress groups', () => {
  const first = message('one', [call('failed', 'account_novels', { args: { offset: 0, limit: 10 }, status: 'failed' })])
  const pending = (offset: number) => projectActivityGroups([first, message('two', [
    { type: 'text', text: '重新读取。' }, call('retry', 'account_novels', { args: { offset, limit: 10 } }),
  ])]).byMessage.get('one')?.get('failed')?.unfinished
  expect(pending(10)).toBe(true)
  expect(pending(0)).toBe(false)
})

it('only settles application of the same candidate in the same run and keeps a later failure', () => {
  const id = 'dm-' + '3'.repeat(48)
  const failed = call('failed', 'cover_apply', { status: 'failed', args: { assetId: 'a' } })
  const first = message(id, [failed])
  const retry = (asset: string, run = 'r') => message('dm-' + '4'.repeat(48), [
    { type: 'text', text: '重新应用。' }, call('retry', 'cover_apply', { args: { coverAssetId: asset } }),
  ], run)
  const group = (next: AgentUIMessage) => projectActivityGroups([first, next]).byMessage.get(id)?.get('failed')
  expect(group(retry('b'))?.unsettled?.callId).toBe('failed')
  expect(group(retry('a', 'other'))?.unsettled?.callId).toBe('failed')
  expect(group(retry('a'))?.retriedBy?.callId).toBe('retry')
  const last = message(id, [call('ok', 'cover_apply', { args: { coverAssetId: 'a' } }), failed])
  expect(projectActivityGroups([last]).byMessage.get(id)?.get('failed')?.unsettled?.callId).toBe('failed')
})

it('settles a durable failed save from a later success for the same card section and retains the original receipt', () => {
  const card = (id: string, section: string, toolId: string) => call(toolId, 'memory_save', {
    args: { memoryId: id, section, memoryType: 'characterCard' },
    display: { kind: 'memoryCard', memoryId: id, memoryType: 'characterCard', title: '卡片' },
  })
  const failed = call('invalid', 'memory_save', {
    status: 'failed', summary: '参数校验失败', args: { memoryId: 'card-a', section: '当前处境' },
  })
  const start = message('dm-' + '2'.repeat(48), [{ type: 'text', text: '整理设定。' }, card('card-b', '当前处境', 'other'), failed])
  const follow = (retry: ActivityCall, otherRun = false) => message('dm-' + '3'.repeat(48), [{ type: 'text', text: '补记。' }, retry], otherRun ? 'another' : 'r')
  const show = (retry: ActivityCall, otherRun = false) => <Transcript messages={completed([start, follow(retry, otherRun)])} />
  const view = render(show(card('card-b', '当前处境', 'wrong-card')))
  const row = screen.getByRole('button', { name: '保存创作设定' })
  fireEvent.click(row)
  view.rerender(show(card('card-a', '关键经历', 'wrong-section')))
  expect(row.textContent).toMatch(/^保存创作设定$/)
  view.rerender(show(card('card-a', '当前处境', 'other-run'), true))
  expect(row.textContent).toMatch(/^保存创作设定$/)
  view.rerender(show(card('card-a', '当前处境', 'retry')))
  expect(row.textContent).toBe('已保存记忆「卡片」')
  expect(row.closest('[data-author-activity]')?.querySelectorAll('[data-activity-tool]')).toHaveLength(2)
  expect(screen.queryByText('保存创作设定')).toBeNull()
  expect(row.closest('[data-author-activity]')?.textContent).not.toMatch(/未完成|暂停|参数校验失败/)
})

it('keeps a continued file write in the original row across a report and intervening read', () => {
  const durable = (id: string, parts: AgentMessagePart[]) => message('dm-' + id.repeat(48), parts)
  const firstWrite = call('first', 'plan_save', { args: { writeBatchId: 'draft' },
    display: { kind: 'planFile', title: '细纲', artifactId: 'outline', content: '开场' } })
  const secondWrite = call('second', 'plan_save', { args: { planId: 'outline', writeBatchId: 'draft', mode: 'append', writeBatchFinal: true },
    display: { kind: 'planDiff', title: '细纲', beforeTitle: '细纲', artifactId: 'outline', before: '开场', after: '开场和结尾' } })
  const first = durable('1', [{ type: 'text', text: '我先写开场。' }, firstWrite])
  const next = durable('2', [{ type: 'text', text: '我再核对结尾并补全。' }, call('read', 'chapter_read'), secondWrite])
  const result = projectActivityGroups([first, next])
  const start = result.byMessage.get(first.id)?.get('first')
  const end = result.byMessage.get(next.id)?.get('second')
  expect(start?.calls.map(call => call.callId)).toEqual([firstWrite.callId, secondWrite.callId])
  expect(end).toBe(start)
  expect(result.byMessage.get(next.id)?.get('read')?.calls.map(p => p.callId)).toEqual(['read'])
})

it('uses the matching later tool result across two durable reports while retaining unrelated failures', () => {
  const durable = (id: string, parts: AgentMessagePart[]) => message('dm-' + id.repeat(48), parts)
  const edit = call('edit', 'chapter_edit_range', { status: 'failed', args: { chapterId: 'draft', oldText: '旧句', newText: '新句' } })
  const first = durable('1', [{ type: 'text', text: '整理这一段。' }, edit])
  const retry = (newText: string) => durable('2', [{ type: 'text', text: '重新保存。' },
    { ...edit, callId: 'retry', status: 'success', args: { chapterId: 'draft', oldText: '旧句', newText } }])
  expect(projectActivityGroups([first, retry('另一个改动')]).byMessage.get(first.id)?.get('edit')?.unsettled?.callId).toBe(edit.callId)
  const corrected = projectActivityGroups([first, retry('新句')]).byMessage.get(first.id)?.get('edit')
  expect(corrected?.unsettled).toBeUndefined()
  expect(corrected?.retriedBy?.status).toBe('success')
  expect(corrected?.calls[0].status).toBe('failed')
})

it('keeps a silent chapter review visible between a durable write and local edits, with grouped memory receipts', () => {
  const durable = (id: string, parts: AgentMessagePart[]) => message('dm-' + id.repeat(48), parts)
  const card = (id: string) => call(id, 'memory_save', {
    display: { kind: 'memoryCard', memoryId: id, memoryType: 'characterCard', title: id },
  })
  const history = completed([
    durable('1', [saved('write')]),
    durable('2', [call('quality', 'quality_analyze')]),
    durable('3', [saved('edit', 'chapter_edit_range'), call('verify', 'chapter_read')]),
    durable('4', [{ type: 'text', text: '记下这次约定。' }, card('a'), card('b')]),
  ])
  const view = render(<Transcript messages={history} />)
  const rows = view.container.querySelectorAll('[data-author-activity]')
  expect(rows).toHaveLength(5)
  expect(rows[0].textContent).toContain('已写入')
  expect(rows[1].textContent).toContain('人类感质量检查')
  expect(rows[2].textContent).toContain('修改')
  expect(rows[3].textContent).toContain('查看')
  expect(rows[4].textContent).toContain('已保存 2 条记忆')
})

it('keeps different chapter batch checks openable under their own headlines even with a shared activity title', () => {
  const review = (reviewType: 'continuity' | 'quality') => call(reviewType, 'chapter_review_batch', {
    display: { kind: 'reviewBatch', reviewType, chapters: [
      { chapterId: 'chapter-a', title: '雨后', orderIndex: 4, revision: 1, status: 'complete' },
      { chapterId: 'chapter-b', title: '窗台', orderIndex: 5, revision: 1, status: 'complete' },
    ] },
  })
  render(<Transcript active="r" messages={[message('batch-checks', [activity, review('continuity'), review('quality')])]} />)
  expect(screen.getByRole('button', { name: '第 4–5 章 · 章节衔接复查完成' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '第 4–5 章 · 人类感质量检查完成' }).querySelector('.agent-processing-shimmer')).toBeNull()
})

it('updates one reading step as its tools run and starts a new save step after each public report', async () => {
  const durable = (id: string, parts: AgentMessagePart[]) => message('dm-' + id.repeat(48), parts)
  const initial = { type: 'text', text: '先对照创作计划和写作指引。' } as const
  const saveReport = { type: 'text', text: '资料已经核对，接下来补充分场。' } as const
  const endingReport = { type: 'text', text: '分场已保存，接下来补写章末落点。' } as const
  const authored = { type: 'activity-title', title: '核对分场准备' } as const
  const plan = call('plan', 'plan_read')
  const skill = call('skill', 'skill_load')
  const first = call('first', 'plan_save', {
    args: { writeBatchId: 'one-plan', title: '细纲' },
    display: { kind: 'planFile', artifactId: 'outline', title: '细纲', content: '分场' },
  })
  const append = (id: string, before: string, after: string, final = false) => call(id, 'plan_save', {
    args: { writeBatchId: 'one-plan', planId: 'outline', mode: 'append', writeBatchFinal: final },
    display: { kind: 'planDiff', artifactId: 'outline', title: '细纲', beforeTitle: '细纲', before, after },
  })
  const liveReceipts = new Set([JSON.stringify([durable('a', []).id, null, plan.callId]), JSON.stringify([durable('a', []).id, null, skill.callId])])
  const view = render(<Transcript active="r" liveToolReceiptIds={liveReceipts}
    messages={[durable('a', [authored, initial, { ...plan, status: 'running' }])]} />)
  const row = await screen.findByRole('button', { name: '正在查看创作计划 · 核对分场准备' })
  expect(row.querySelector('[data-activity-ink]')?.textContent).toBe('正在查看创作计划 · 核对分场准备')
  view.rerender(<Transcript active="r" liveToolReceiptIds={liveReceipts}
    messages={[durable('a', [authored, initial, plan, { ...skill, status: 'running' }])]} />)
  expect(await screen.findByRole('button', { name: '正在加载创作技能 · 核对分场准备' })).toBe(row)
  expect(row.querySelector('[data-activity-ink]')?.textContent).toBe('正在加载创作技能 · 核对分场准备')

  const reads = durable('a', [authored, initial, plan, skill])
  const firstSave = durable('b', [saveReport, first])
  const quietAppend = durable('c', [append('more-scenes', '分场', '分场与转折')])
  const lastSave = durable('d', [endingReport, append('closing', '分场与转折', '分场与转折及收尾', true)])
  view.rerender(<Transcript messages={completed([reads, firstSave, quietAppend, lastSave])} />)
  expect(screen.getByRole('button', { name: '已查看创作计划、加载创作技能 · 核对分场准备' })).toBe(row)
  const saves = screen.getAllByRole('button', { name: '已保存《细纲》' })
  expect(saves).toHaveLength(1)
  expect(view.container.querySelectorAll('.agent-activity-step')).toHaveLength(2)
  const between = screen.getByText(endingReport.text)
  expect(saves[0].compareDocumentPosition(between) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(saves[0].closest('[data-author-activity]')?.textContent).toContain('细纲')
  fireEvent.click(row)
  expect(row.closest('[data-author-activity]')?.querySelectorAll('[data-activity-tool]')).toHaveLength(2)
})

it.each([
  ['plan', false], ['plan', true], ['chapter', false], ['chapter', true],
] as const)('keeps the saved %s detail mounted throughout appends (explicit batch %s)', (kind, explicit) => {
  const plan = kind === 'plan'
  const batch = explicit ? { writeBatchId: 'draft' } : {}
  const body = '文'.repeat(166)
  const segment = (id: string, start: number, end?: number) => call(id, plan ? 'plan_save' : start ? 'chapter_append' : 'chapter_write', {
    args: { ...batch, ...(plan ? start ? { planId: 'target', mode: 'append' } : { title: '第一卷细纲' } : { chapterId: 'target' }),
      ...(explicit && end === 166 && { writeBatchFinal: true }) },
    status: end === undefined ? 'running' : 'success',
    display: end === undefined ? undefined : !plan
      ? { kind: 'chapterDiff', chapterId: 'target', chapterTitle: '第一章', before: body.slice(0, start), after: body.slice(0, end), appliedDirectly: true }
      : start ? { kind: 'planDiff', artifactId: 'target', title: '第一卷细纲', beforeTitle: '第一卷细纲', before: body.slice(0, start), after: body.slice(0, end) }
        : { kind: 'planFile', artifactId: 'target', title: '第一卷细纲', content: body.slice(0, end) },
  })
  const writes = [segment('a', 0, 66)]
  const draw = () => <Transcript messages={[message('write', [...writes])]} active="r" />
  const view = render(draw())
  const row = view.container.querySelector('.agent-activity-step')!
  fireEvent.click(row)
  const detail = view.container.querySelector('.agent-activity-detail')!
  const target = detail.querySelector('button')
  for (const [id, before, after] of [['b', 66, 118], ['c', 118, 166]] as const) {
    const saved = view.container.querySelector('[data-activity-tool]')!.textContent
    writes.push(segment(id, before))
    view.rerender(draw())
    expect(row.querySelector('[data-activity-running]')).toBeTruthy()
    expect(view.container.querySelector('[data-activity-tool]')!.textContent).toBe(saved)
    expect(view.container.querySelector('.agent-activity-detail')).toBe(detail)
    writes[writes.length - 1] = segment(id, before, after)
    view.rerender(draw())
    expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
    expect(view.container.querySelector('.agent-activity-detail')).toBe(detail)
    expect(detail.querySelector('button')).toBe(target)
    expect(detail.textContent).toContain(after + ' 字')
  }
})

it.each(['plan', 'chapter', 'create'] as const)('combines consecutive %s receipts without batch metadata', kind => {
  const initial = kind === 'plan' ? 'plan_save' : kind === 'create' ? 'chapter_create' : 'chapter_write'
  const append = kind === 'plan' ? 'plan_save' : 'chapter_append'
  const args = { ...(kind === 'plan' ? { planId: 'target', mode: 'append' } : { chapterId: 'target' }) }
  const diff = (before: string, after: string): ActivityCall['display'] => kind === 'plan'
    ? { kind: 'planDiff', artifactId: 'target', title: '计划', beforeTitle: '计划', before, after }
    : { kind: 'chapterDiff', chapterId: 'target', chapterTitle: '章节', before, after, appliedDirectly: true }
  const first = call('one', initial, { args: kind === 'plan' ? {} : args, display: kind === 'plan'
    ? { kind: 'planFile', artifactId: 'target', title: '计划', content: '第一段' } : diff('', '第一段') })
  const messages = [message('one', [first, call('two', append, { args, display: diff('第一段', '第一段第二段') }),
    call('three', append, { args, display: diff('第一段第二段', '第一段第二段第三段') })])]
  const view = render(<Transcript messages={messages} active="r" />)
  fireEvent.click(view.container.querySelector('.agent-activity-step')!)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
  view.rerender(<Transcript messages={messages} />)
  expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
  expect(view.container.textContent).not.toContain('未完成')
})

it.each(['plan', 'chapter'] as const)('shows one file tool for three %s sections both expanded and restored', kind => {
  const initial = kind === 'plan' ? 'plan_save' : 'chapter_write'
  const append = kind === 'plan' ? 'plan_save' : 'chapter_append'
  const args = { writeBatchId: 'long-write', ...(kind === 'plan' ? { planId: 'target', mode: 'append' } : { chapterId: 'target' }) }
  const diff = (before: string, after: string): ActivityCall['display'] => kind === 'plan'
    ? { kind: 'planDiff', artifactId: 'target', title: '计划', beforeTitle: '计划', before, after }
    : { kind: 'chapterDiff', chapterId: 'target', chapterTitle: '章节', before, after, appliedDirectly: true }
  const first = call('one', initial, { args: kind === 'plan' ? { writeBatchId: 'long-write' } : args, display: kind === 'plan'
    ? { kind: 'planFile', artifactId: 'target', title: '计划', content: '第一段' } : diff('', '第一段') })
  const report = { type: 'text', text: '第一段已完成，接着写下一段。' } as const
  const remaining = [message('two', [report, call('two', append, { args, display: diff('第一段', '第一段第二段') })]),
    message('three', [call('three', append, { args: { ...args, writeBatchFinal: true }, display: diff('第一段第二段', '第一段第二段第三段') })])]
  const start = message('one', [first])
  const view = render(<Transcript messages={[start]} active="r" />)
  const row = view.container.querySelector('.agent-activity-step')!
  fireEvent.click(row)
  const liveInput: AgentUIMessage = { id: 'live-interjection', runId: 'r', role: 'user', createdAt: '', liveInput: true, parts: [] }
  const liveReply = message('live-reply-interjection', [{ type: 'text', text: '收到，接着写。', afterTools: true }])
  view.rerender(<Transcript messages={[start, liveInput, liveReply]} active="r" />)
  expect(view.container.querySelector('.agent-activity-step')).toBe(row)
  expect(row.querySelector('[data-activity-running]')).toBeTruthy()
  expect(row.textContent).not.toContain('未完成')
  expect(screen.getByText('收到，接着写。')).toBeTruthy()
  view.rerender(<Transcript messages={[start, liveInput, liveReply, ...remaining]} active="r" />)
  expect(view.container.querySelectorAll('.agent-activity-step')).toHaveLength(1)
  expect(view.container.querySelector('.agent-activity-step')).toBe(row)
  view.rerender(<Transcript messages={[start, ...remaining]} active="r" />)
  const assertThree = () => {
    expect(view.container.querySelectorAll('.agent-activity-step')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
    expect(screen.getByText(report.text)).toBeTruthy()
    expect(row.textContent).not.toMatch(/批|分段/)
  }
  expect(view.container.querySelector('.agent-activity-step')).toBe(row)
  assertThree()
  view.unmount()
  const restored = render(<Transcript messages={structuredClone([start, ...remaining])} />)
  fireEvent.click(restored.container.querySelector('.agent-activity-step')!)
  expect(restored.container.querySelectorAll('.agent-activity-step')).toHaveLength(1)
  expect(restored.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
  const single = render(<Transcript messages={[message('single', [call('ordinary', initial, { args: {}, display: kind === 'plan'
    ? { kind: 'planFile', artifactId: 'target', title: '计划', content: '第一段第二段第三段' } : diff('', '第一段第二段第三段') })])]} />)
  fireEvent.click(single.container.querySelector('.agent-activity-step')!)
  expect(restored.container.querySelector('[data-author-activity]')?.textContent).toBe(single.container.querySelector('[data-author-activity]')?.textContent)
  single.unmount()
  const read = message('verify', [call('verify', kind === 'plan' ? 'plan_read' : 'chapter_read', { args })])
  restored.rerender(<Transcript messages={[start, read, ...remaining]} />)
  expect(restored.container.querySelectorAll('.agent-activity-step')).toHaveLength(2)
  expect(restored.container.querySelectorAll('[data-activity-tool]')).toHaveLength(1)
  expect(restored.container.querySelector('[data-activity-tool]')?.getAttribute('data-activity-tool')).toBe(initial)
  const failed = message('three', [call('three', append, { args, status: 'failed' })])
  restored.rerender(<Transcript messages={[start, remaining[0], failed]} />)
  const entries = restored.container.querySelectorAll('[data-activity-tool]')
  expect(entries).toHaveLength(1)
  expect(entries[0].textContent).toMatch(/^已暂停.*已保留部分内容/)
  const otherTarget = kind === 'plan' ? { planId: 'other' } : { chapterId: 'other' }
  for (const otherArgs of [{ ...args, ...otherTarget }, { ...args, writeBatchId: undefined }, { ...args, writeBatchId: 'separate-work' }]) {
    restored.rerender(<Transcript messages={[start, ...remaining, message('other', [call('four', append, { args: otherArgs })])]} />)
    expect(restored.container.querySelectorAll('.agent-activity-step')).toHaveLength(2)
  }
})

it('uses completion labels for saved actions while keeping all grouped receipts available', () => {
  const view = render(<Transcript messages={[message('save', [
    call('plan-1', 'plan_save'), call('plan-2', 'plan_save'),
    call('setting', 'memory_save'), call('progress', 'chapter_bridge_commit'),
    call('rename', 'plan_rename'), call('delete', 'plan_delete'),
    call('failed-plan', 'plan_save', { status: 'failed' }),
  ])]} />)
  const plan = screen.getByRole('button', { name: '已完成创作计划', exact: true })
  expect(screen.getByRole('button', { name: '已完成创作设定' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '已完成章节进展' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '已完成计划重命名' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '已完成计划删除' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '已暂停保存创作计划' })).toBeTruthy()
  fireEvent.click(plan)
  expect(plan.closest('[data-author-activity]')?.querySelectorAll('[data-activity-tool="plan_save"]')).toHaveLength(2)
  expect(view.container.textContent).not.toMatch(/已保存| · 2 次/)
})

it('keeps grouped subagent receipts associated with the correct call', () => {
  const a = call('a', 'subagent_run')
  const b = call('b', 'subagent_run')
  const childA = call('child', 'plan_read', { subagentCallId: 'a' })
  const childB = call('child', 'chapter_read', { subagentCallId: 'b' })
  const view = render(<Transcript messages={[message('a', [a, childA]), message('b', [childB, b])]} />)
  const rows = view.container.querySelectorAll('[data-author-activity] > button')
  expect(rows).toHaveLength(1)
  fireEvent.click(rows[0])
  expect(Array.from(view.container.querySelectorAll('[data-activity-tool]'), el => el.getAttribute('data-activity-tool')))
    .toEqual(['subagent_run', 'plan_read', 'subagent_run', 'chapter_read'])
})

it('opens useful cover, plan and report details without displaying their internal identifiers', () => {
  const view = render(<Transcript messages={[message('a', [
    call('cover', 'cover_generate', { display: { kind: 'coverImages', images: [{ id: 'PRIVATE_COVER', url: '/images/example.png' }] } }),
    call('plan', 'plan_save', { display: { kind: 'planFile', artifactId: 'PRIVATE_PLAN', title: '后续大纲', content: '公开大纲示例' } }),
    call('report', 'quality_analyze', { display: { kind: 'qualityReport', reportId: 'PRIVATE_REPORT', chapterId: 'internal-chapter-id',
      chapterRevision: 222, status: 'passed', repairRound: 0, findings: [{ id: 'PRIVATE_FINDING', signal: 'PRIVATE_SIGNAL', label: '表达建议',
        severity: 'advisory', evidence: '一句合成正文。', explanation: '这句话可以更简练。', suggestion: '删去重复用词。', disposition: 'pending' }] } }),
  ])]} />)
  view.container.querySelectorAll('[data-author-activity] > button').forEach(button => fireEvent.click(button))
  expect(screen.getByText('后续大纲')).toBeTruthy()
  fireEvent.click(screen.getByText('1 条建议'))
  expect(screen.getByText('表达建议')).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/PRIVATE_|internal-chapter-id|r222|已允许|INTERNAL_FAILURE_CODE/)
})

it('shows elapsed processing time and folds the completed process without hiding the final reply', () => {
  const parts: AgentMessagePart[] = [
    reasoning,
    { type: 'text', text: '我会先查看前文。' },
    call('read', 'chapter_read'),
    { type: 'text', text: '这是最终回复。' },
  ]
  function TimedReply({ active }: { active: boolean }) {
    const [expanded, setExpanded] = useState(false)
    const open = active || expanded
    return <>
      <AuthorActivitySummary active={active} open={open}
        timing={{ elapsedMs: 65000, activeSince: active ? new Date().toISOString() : null, lastSeq: 2, status: active ? 'running' : 'finished' }}
        onToggle={active ? undefined : () => setExpanded(value => !value)} />
      <AuthorActivityParts parts={parts} messageId="mixed" runActive={active} processOpen={open} activityChapters={chapters} />
    </>
  }
  const view = render(<TimedReply active />)
  const readLabel = `已查看《${title}》`
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('已处理 1分钟 5秒')
  expect(screen.getByRole('button', { name: readLabel })).toBeTruthy()

  view.rerender(<TimedReply active={false} />)
  const summary = screen.getByRole('button', { name: /^用时/, expanded: false })
  expect(summary.textContent).toBe('用时 1分钟 5秒')
  expect(screen.queryByRole('button', { name: readLabel })).toBeNull()
  expect(screen.getByText('我会先查看前文。').closest('[aria-hidden="true"]')).toBeTruthy()
  expect(screen.getByText('这是最终回复。').closest('[aria-hidden="true"]')).toBeNull()

  fireEvent.click(summary)
  const step = screen.getByRole('button', { name: readLabel })
  const arrow = step.querySelector('.agent-activity-chevron')
  expect(arrow?.previousElementSibling?.textContent).toBe(readLabel)
  fireEvent.click(step)
  expect(screen.getByRole('button', { name: '打开章节' })).toBeTruthy()
  fireEvent.click(summary)
  expect(screen.queryByRole('button', { name: readLabel })).toBeNull()
  expect(screen.getByText('这是最终回复。')).toBeTruthy()
})

it('keeps an actual saved result on silent legacy outlines without inserting transition prose', () => {
  const plan = call('plan', 'plan_save', {
    display: { kind: 'planFile', artifactId: 'INTERNAL_PLAN', title: '第四章细纲', content: '合成细纲。' },
  })
  const read = message('read', [reasoning, call('read', 'plan_read')])
  const outline = message('outline', [plan])
  const silent = projectActivityGroups([read, outline])
  const view = render(<Transcript messages={[read, outline]} />)
  expect(view.container.querySelector('[data-author-progress]')).toBeNull()
  expect(silent.savedReplyByRun.get('r')).toBe('已完成《第四章细纲》的更新。')

  const prose: AgentMessagePart = { type: 'text', text: '我会让第四章承接上一章的来访。' }
  const final: AgentMessagePart = { type: 'text', text: '细纲保留了来访者未说明的目的。' }
  const narrated = projectActivityGroups([message('read', [prose, ...read.parts]), message('outline', [prose, plan, final])])
  expect(narrated.authorSpokeByRun.has('r')).toBe(true)
  expect(activityAnswerText([prose, plan, final])).toBe(final.text)
  expect(activityAnswerText([prose, plan])).toBe('')
  expect(projectActivityGroups([message('failed', [{ ...plan, status: 'failed' }])]).savedReplyByRun.has('r')).toBe(false)
  expect(projectActivityGroups([message('preview', [saved('candidate', 'chapter_edit_range'), {
    ...saved('candidate', 'chapter_edit_range'),
    display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: '候选', before: '', after: '候选正文', appliedDirectly: false },
  }])]).savedReplyByRun.has('r')).toBe(false)
})

it('shows the shimmer only on actual tool work and preserves the completed receipt', () => {
  const opening: AgentMessagePart = { type: 'text', text: '我先核对前文，再写这章。' }
  const read = call('read', 'chapter_read', { status: 'running' })
  const view = render(<AuthorActivityParts parts={[opening, reasoning]} messageId="run" runActive />)
  const shimmer = () => view.container.querySelectorAll('.agent-processing-shimmer')
  expect(shimmer()).toHaveLength(0)
  expect(view.container.textContent).not.toMatch(/正在处理|正在思考|•••/)
  const slot = view.container.querySelector('[data-author-step]')
  const openingNode = screen.getByText(opening.text)
  expect(slot).toBeNull()
  const group = projectActivityGroups([message('run', [opening, read])])
  view.rerender(<AuthorActivityParts parts={[opening, read]} messageId="run" runActive activeGroupId={group.runningByRun.get('r')?.id}
    groups={group.byMessage.get('run')} liveToolReceiptIds={new Set([JSON.stringify(['run', null, 'read'])])} activityChapters={chapters} />)
  expect(shimmer()).toHaveLength(1)
  const step = screen.getByRole('button', { name: `正在查看《${title}》` })
  expect(step.closest('[data-author-step]')).toBeTruthy()
  expect(step.querySelector('[data-activity-ink]')).toBeTruthy()
  expect(screen.getByText(opening.text)).toBe(openingNode)
  fireEvent.click(step!)
  expect(step?.getAttribute('aria-expanded')).toBe('true')
  expect(shimmer()[0].closest('button')?.className).not.toMatch(/hover:bg|rounded/)
  const done = { ...read, status: 'success' as const }
  view.rerender(<AuthorActivityParts parts={[opening, done]} messageId="run" runActive />)
  expect(shimmer()).toHaveLength(0)
  expect(screen.getByRole('button', { name: '已核对前文' })).toBe(step)
  expect(view.container.textContent).not.toMatch(/正在处理|•••/)
  expect(step?.getAttribute('aria-expanded')).toBe('true')
  view.rerender(<AuthorActivityParts parts={[opening, done, { type: 'text', text: '这是正文信道的答复。' }]} messageId="run" runActive={false} />)
  expect(shimmer()).toHaveLength(0)
  expect(screen.getByText('这是正文信道的答复。')).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/RAW_THOUGHT_ONLY|正在处理/)
})

it('shows one compact location per matching chapter and keeps read targets accessible', () => {
  const hits = call('search', 'project_search', {
    display: { kind: 'projectSearch', query: '旧钥匙', total: 3, matches: [{
      volumeTitle: '归途卷', chapterId: 'PRIVATE_CHAPTER', chapterTitle: '关门前', field: 'content', offset: 41,
      length: 3, contextBefore: '她摸到一把', match: '旧钥匙', contextAfter: '。',
    }, {
      volumeTitle: '归途卷', chapterId: 'PRIVATE_CHAPTER', chapterTitle: '关门前', field: 'content', offset: 81,
      length: 3, contextBefore: '门后的长段摘录', match: '旧钥匙', contextAfter: '。',
    }, {
      chapterId: 'PRIVATE_NEXT', chapterTitle: '交接', field: 'summary', offset: 0,
      length: 3, contextBefore: '', match: '旧钥匙', contextAfter: '',
    }] },
  })
  const legacy = call('older', 'project_search', { summary: '全书检索“收据” · 0 处' })
  const read = call('chapter', 'chapter_read', { display: {
    kind: 'chapterRef', chapterId: 'PRIVATE_CHAPTER', title: '关门前', wordCount: 920, range: { start: 20, end: 75 },
  } })
  const plan = call('plan-read', 'plan_read', { display: {
    kind: 'readSources', items: [{ title: '全书大纲', preview: '计划的长段摘录', target: { kind: 'plan', id: 'PRIVATE_PLAN' } }],
  } })
  const view = render(<Transcript messages={[message('read', [hits, legacy, read, plan])]} />)
  for (const toggle of view.container.querySelectorAll('[data-author-activity] > button')) fireEvent.click(toggle)
  expect(screen.getByText('搜索「旧钥匙」 · 3 处')).toBeTruthy()
  expect(screen.getByText('搜索「收据」 · 无匹配')).toBeTruthy()
  expect(screen.getByText(/正文第 42 字等/)).toBeTruthy()
  expect(screen.getByText(/正文第 21–75 字/)).toBeTruthy()
  expect(screen.getAllByRole('button', { name: '《关门前》' })).toHaveLength(1)
  expect(screen.getByRole('button', { name: '《交接》' })).toBeTruthy()
  expect(screen.getByText('· 章节摘要')).toBeTruthy()
  expect(screen.getByRole('button', { name: '《全书大纲》' })).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/PRIVATE_|她摸到一把|长段摘录|正文第 82 字/)
  fireEvent.click(screen.getByRole('button', { name: '《全书大纲》' }))
  expect(useAgentStore.getState().toolNavigationRequest).toMatchObject({ toolName: 'plan_read', args: { planId: 'PRIVATE_PLAN' } })
  fireEvent.click(screen.getByRole('button', { name: '《交接》' }))
  expect(useAgentStore.getState().toolNavigationRequest).toMatchObject({ toolName: 'project_search', args: { chapterId: 'PRIVATE_NEXT' } })
  act(() => useAgentStore.getState().clearToolNavigationRequest())
})

it('resolves memory search chapter references from the current directory when expanding persisted results', () => {
  const chapterId = 'cm' + '1'.repeat(23)
  const untitledId = 'cm' + '2'.repeat(23)
  const absentId = 'af9d6970-0d7c-4a3c-81b2-ad9346657dfa'
  const namedCharacterId = 'ba6fe7fa-66e6-4286-ad4c-4c1d346c2fa5'
  const characterName = `章节:${namedCharacterId}`
  const stored = call('memory', 'memory_search', {
    args: { query: '梳理伏笔' },
    summary: '检索"梳理伏笔" · 命中 6 条',
    display: { kind: 'readSources', items: [
      { title: `章节:${chapterId}`, preview: '历史摘要', memoryType: 'chapterSummary' },
      { title: `chapter：${absentId}`, memoryType: 'chapterSummary' },
      { title: '沈秋', memoryType: 'characterCard' },
      { title: '章节：守门人的旧事', memoryType: 'storyArc' },
      { title: `章节:${untitledId}`, memoryType: 'chapterSummary' },
      { title: characterName, preview: '同名章节：旧日故事。', memoryType: 'characterCard' },
    ] },
  })
  const restoredParts = JSON.parse(JSON.stringify([stored])) as AgentMessagePart[]
  const directory = new Map([
    [chapterId, { title: '第四章 《沿岸的灯》', orderIndex: 11 }],
    [untitledId, { title: '', orderIndex: 12 }],
    [namedCharacterId, { title: '同名章节', orderIndex: 13 }],
  ])
  const show = (activityChapters?: typeof directory) => <AuthorActivityParts
    parts={restoredParts} messageId="restored-memory" runActive={false} activityChapters={activityChapters}
  />
  const view = render(show(directory))
  fireEvent.click(screen.getByRole('button', { name: '已核对前文' }))
  expect(screen.queryByText('第 11 章 · 沿岸的灯')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '已查找作品设定' }))
  expect(screen.getByText('第 11 章 · 沿岸的灯')).toBeTruthy()
  expect(screen.getByText('第 12 章')).toBeTruthy()
  expect(screen.getByText('章节摘要（无法定位章节）')).toBeTruthy()
  expect(screen.getByText('沈秋')).toBeTruthy()
  expect(screen.getByText('章节：守门人的旧事')).toBeTruthy()
  expect(screen.getByText(characterName)).toBeTruthy()
  expect(screen.queryByText('第 13 章 · 同名章节')).toBeNull()
  for (const id of [chapterId, untitledId, absentId]) expect(view.container.textContent).not.toContain(id)

  view.rerender(show(new Map([[untitledId, { title: '渡口', orderIndex: 11 }]])))
  expect(screen.queryByText('第 11 章 · 沿岸的灯')).toBeNull()
  expect(screen.getByText('第 11 章 · 渡口')).toBeTruthy()
  expect(screen.getAllByText('章节摘要（无法定位章节）')).toHaveLength(2)
  expect(view.container.textContent).not.toContain(chapterId)
  expect(restoredParts).toEqual([stored])
})

it.each([
  { label: 'character filter', memoryType: 'characterCard', preview: '雁归时：人物提及当章。', expected: 'literal' },
  { label: 'chapter filter', memoryType: 'chapterSummary', preview: undefined, expected: '第 7 章 · 雁归时' },
  { label: 'matching summary preview', memoryType: undefined, preview: '雁归时：抵达旧驿站。', expected: '第 7 章 · 雁归时' },
  { label: 'ambiguous preview', memoryType: undefined, preview: '人物只在结尾出场。', expected: '历史设定（名称暂不可用）' },
])('uses original filter and preview evidence in legacy memory search results ($label)', ({ memoryType, preview, expected }) => {
  const chapterId = 'af9d6970-0d7c-4a3c-81b2-ad9346657dfa'
  const title = `章节:${chapterId}`
  const stored = call('legacy-memory', 'memory_search', {
    args: { query: '梳理伏笔', memoryType },
    display: { kind: 'readSources', items: [{ title, preview }] },
  })
  const view = render(<AuthorActivityParts parts={[stored]} messageId="legacy" runActive={false}
    activityChapters={new Map([[chapterId, { title: '雁归时', orderIndex: 7 }]])} />)
  fireEvent.click(screen.getByRole('button', { name: '已核对前文' }))
  expect(screen.getByText(expected === 'literal' ? title : expected)).toBeTruthy()
  if (expected !== 'literal') expect(view.container.textContent).not.toContain(chapterId)
})

it('keeps lengthy read receipts collapsed and signals remaining content independently in each scroll area', () => {
  const count = 12
  const search = call('search', 'project_search', {
    display: { kind: 'projectSearch', query: '钥匙', total: count, matches: Array.from({ length: count }, (_, index) => ({
      chapterId: `chapter-${index}`, chapterTitle: `合成章节 ${index}`, field: 'content', offset: index,
      length: 2, contextBefore: '', match: '钥匙', contextAfter: '',
    })) },
  })
  const view = render(<Transcript messages={[message('read', [search, ...Array.from({ length: count }, (_, index) => call(`read-${index}`, 'chapter_read'))])]} />)
  fireEvent.click(screen.getByRole('button', { name: '已核对前文' }))
  const records = view.container.querySelector<HTMLElement>('[data-activity-scroll="records"]')!
  const toggle = screen.getByRole('button', { name: '搜索「钥匙」 · 12 处', expanded: false })
  expect(screen.queryByRole('button', { name: '《合成章节 11》' })).toBeNull()
  expect(records.hasAttribute('tabindex')).toBe(false)

  Object.defineProperties(records, { clientHeight: { value: 224 }, scrollHeight: { value: 364 } })
  fireEvent.scroll(records)
  expect(screen.getByRole('group', { name: '工具记录' })).toBe(records)
  expect(records.parentElement?.getAttribute('data-activity-scroll-more')).toBe('true')
  expect(records.tabIndex).toBe(0)

  toggle.focus()
  fireEvent.click(toggle)
  const detail = records.querySelector<HTMLElement>('[data-activity-scroll="detail"]')!
  Object.defineProperties(detail, { clientHeight: { value: 168 }, scrollHeight: { value: 264 } })
  fireEvent.scroll(detail)
  expect(screen.getByRole('group', { name: '工具详情' })).toBe(detail)
  expect(detail.parentElement?.getAttribute('data-activity-scroll-more')).toBe('true')
  expect(screen.getByRole('button', { name: '《合成章节 11》' })).toBeTruthy()
  detail.scrollTop = 96
  fireEvent.scroll(detail)
  expect(detail.parentElement?.hasAttribute('data-activity-scroll-more')).toBe(false)
  expect(detail.tabIndex).toBe(0)
  expect(records.parentElement?.getAttribute('data-activity-scroll-more')).toBe('true')

  fireEvent.click(toggle)
  expect(screen.queryByRole('group', { name: '工具详情' })).toBeNull()
  expect(document.activeElement).toBe(toggle)
})

it('shows the opening report before the first actual activity', () => {
  const text: AgentMessagePart = { type: 'text', text: '前文已经有来访情节。' }
  const tool = call('new-check', 'chapter_read', { status: 'running' })
  const view = render(<AuthorActivityParts parts={[reasoning]} messageId="work" runActive />)
  view.rerender(<AuthorActivityParts parts={[reasoning, text]} messageId="work" runActive />)
  const paragraph = screen.getByText(text.text)
  expect(view.container.querySelector('[data-author-step]')).toBeNull()

  const projection = projectActivityGroups([message('work', [reasoning, text, tool])])
  view.rerender(<AuthorActivityParts parts={[reasoning, text, tool]} messageId="work" runActive
    groups={projection.byMessage.get('work')} activeGroupId={projection.runningByRun.get('r')?.id} />)
  const activeTool = screen.getByRole('button', { name: '正在核对前文' })
  expect(paragraph.compareDocumentPosition(activeTool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(view.container.querySelectorAll('[data-author-step]')).toHaveLength(1)
  expect(view.container.querySelectorAll('.agent-processing-shimmer')).toHaveLength(1)

  const followup: AgentMessagePart = { type: 'text', text: '我已经查到来访的位置。' }
  const finished = { ...tool, status: 'success' as const }
  view.rerender(<AuthorActivityParts parts={[reasoning, text, finished, followup]} messageId="work" runActive={false} />)
  expect(view.container.querySelectorAll('[data-author-step]')).toHaveLength(1)
  expect(screen.getByRole('button', { name: '已核对前文' })).toBe(activeTool)
  expect(activeTool.compareDocumentPosition(screen.getByText(followup.text)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/梳理前文|RAW_THOUGHT_ONLY/)
})

it('keeps the import confirmation reachable without opening the activity', () => {
  const part = call('import', 'novel_import', {
    status: 'running', importWaiting: { url: '/studio/novel/work?import=ready', expiresAt: '2099-01-01' },
  })
  render(<Transcript active="r" messages={[message('a', [part])]} />)
  expect(screen.getByRole('button', { name: '等待你确认导入', expanded: false })).toBeTruthy()
  expect(screen.getByRole('link', { name: '核对原文并确认导入' }).getAttribute('href')).toBe('/studio/novel/work?import=ready')
})

it('finishes the previous title with ink when the next stage already owns the animation ticket', () => {
  vi.useFakeTimers()
  const read = message('first', [activity, call('read', 'chapter_read')])
  const plan = message('next', [{ type: 'text', text: '我已核对老周的出场时间，接下来整理细纲。' }, { type: 'activity-title', title: '整理下一章细纲' }, call('write', 'plan_save', { status: 'running' })])
  const live = new Set([JSON.stringify(['first', null, 'read']), JSON.stringify(['next', null, 'write'])])
  const show = (messages: AgentUIMessage[]) => <Transcript active="r" messages={messages} liveToolReceiptIds={live} />
  const view = render(show([read]))
  const ink = view.container.querySelector('[data-activity-ink]')!
  fireEvent(ink, new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  view.rerender(show([read, plan]))
  // The intervening report paints before the following tool is admitted.
  act(() => vi.advanceTimersByTime(50))
  expect(screen.getByRole('button', { name: '已' + goalTitle }).querySelector('[data-activity-ink]')).toBeTruthy()
  expect(screen.getByRole('button', { name: '正在整理下一章细纲' }).querySelector('[data-activity-ink]')).toBeTruthy()
})

it('inks live title changes and the transition to pause once, without replaying restored labels', () => {
  const pending = call('two', 'chapter_read', { status: 'running' })
  const renderStep = (title: string, paused = false) => {
    const item = message('lookup', [{ type: 'activity-title', title }, pending])
    return <Transcript active={paused ? undefined : 'r'} messages={paused ? [{ ...item, runTiming: stoppedTiming }] : [item]}
      liveToolReceiptIds={paused ? undefined : new Set([JSON.stringify(['lookup', null, 'two'])])} />
  }
  const view = render(renderStep('核对前文'))
  const ink = () => view.container.querySelector('[data-activity-ink]')
  expect(ink()?.textContent).toBe('正在核对前文')
  fireEvent(ink()!, new Event('AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd', { bubbles: true }))
  view.rerender(renderStep('检查章节衔接'))
  expect(ink()?.textContent).toBe('正在检查章节衔接')
  view.rerender(renderStep('检查章节衔接', true))
  expect(ink()?.textContent).toBe('已暂停检查章节衔接')
  const pausedInk = ink()
  view.rerender(renderStep('检查章节衔接', true))
  expect(ink()).toBe(pausedInk)
  view.unmount()
  const history = render(renderStep('检查章节衔接', true))
  expect(history.container.querySelector('[data-activity-ink]')).toBeNull()
})

it('shows a paused group and interrupted tool alongside completed siblings, then resumes in place', () => {
  const read = call('one', 'chapter_read', { args: { chapterId: 'internal-chapter-id' } })
  const pending = call('two', 'chapter_read', { args: { chapterId: 'other' }, status: 'running' })
  const items = (status: ActivityCall['status']) => [{ ...message('lookup', [read, { ...pending, status }]), runTiming: stoppedTiming }]
  const view = render(<Transcript messages={items('running')} />)
  const row = screen.getByRole('button', { name: '已暂停核对前文' })
  fireEvent.click(row)
  expect(screen.getByText('已暂停查看章节')).toBeTruthy()
  expect(screen.getByText(`已查看《${title}》`)).toBeTruthy()
  expect(view.container.querySelector('.agent-processing-shimmer')).toBeNull()
  view.rerender(<Transcript messages={items('failed')} />)
  expect(screen.getByRole('button', { name: '已暂停核对前文', expanded: true })).toBe(row)
  expect(screen.getByText('已暂停查看章节')).toBeTruthy()
  view.rerender(<Transcript active="r" messages={[message('lookup', [read, pending])]} />)
  expect(view.container.textContent).not.toMatch(/未完成|暂停|重试/)
  view.rerender(<Transcript messages={completed([message('lookup', [read, { ...pending, status: 'success' }])])} />)
  expect(screen.getByRole('button', { name: '已查看 2 章正文', expanded: true })).toBe(row)
})

it('keeps a confirmed pre-edit review distinct from a failed or interrupted current check', () => {
  const old = call('old', 'quality_analyze', { reviewOutcome: 'stale', reviewedChapter: { chapterId: 'internal-chapter-id', revision: 2 } })
  const saved = call('read', 'memory_search')
  const view = render(<Transcript messages={completed([message('check', [old, saved])])} />)
  expect(view.container.textContent).not.toMatch(/未完成|重试|暂停/)
  const broken = call('broken', 'quality_analyze', { status: 'failed' })
  view.rerender(<Transcript active="r" messages={[message('check', [broken])]} />)
  expect(view.container.textContent).not.toMatch(/未完成|重试|已暂停|复查完成/)
  view.rerender(<Transcript messages={[{ ...message('check', [broken]), runTiming: stoppedTiming }]} />)
  const row = screen.getByRole('button', { name: '已暂停人类感质量检查' })
  fireEvent.click(row)
  expect(screen.getAllByText('已暂停人类感质量检查')).toHaveLength(2)
  view.rerender(<Transcript messages={completed([message('check', [broken, call('resolved', 'quality_analyze')])])} />)
  expect(view.container.textContent).not.toMatch(/未完成|重试|已暂停/)
  expect(screen.getByRole('button', { name: '人类感质量检查完成' })).toBe(row)
  expect(view.container.querySelectorAll('[data-activity-tool="quality_analyze"]')).toHaveLength(1)
})

it('keeps a finished step caption on terminal hydration without freezing the next stage', () => {
  const id = 'dm-' + '1'.repeat(48)
  const report = { type: 'text' as const, text: '资料齐了，继续下一步。' }
  const done = call('outline', 'plan_read')
  const next = call('next', 'memory_search')
  const live = message(id, [activity, done, report, next])
  const view = render(<Transcript active="r" messages={[live]} />)
  const first = view.container.querySelector('.agent-activity-step')
  expect(first?.textContent).toContain(goalTitle)
  const caption = first?.textContent
  view.rerender(<Transcript messages={completed([message(id, [done, report, next])])} />)
  expect(view.container.querySelector('.agent-activity-step')?.textContent).toBe(caption)
  expect(view.container.querySelectorAll('.agent-activity-step')[1]?.textContent).not.toContain(goalTitle)
})

it.each(['chapter_edit_range', 'memory_save', 'chapter_read', 'skill_load'])('keeps one %s row through rejected arguments, correction and history', name => {
  const original = message('dm-' + 'a'.repeat(48), [call('bad', name, { status: 'failed', argumentRejected: true, summary: '参数校验失败' })])
  const retry = (status: 'running' | 'success') => message('dm-' + 'b'.repeat(48), [call('fixed', name, { status, summary: '完成' })])
  const view = render(<Transcript messages={[original]} active="r" />)
  expect(view.container.textContent).not.toContain('参数校验失败')
  const row = view.container.querySelector('button')
  expect(row).toBeTruthy()
  for (const status of ['running', 'success'] as const) {
    const messages = [original, retry(status)]
    const { byMessage } = projectActivityGroups(messages)
    const first = byMessage.get(original.id)?.get('bad')
    expect(first).toBe(byMessage.get(messages[1].id)?.get('fixed'))
    expect(first?.calls.map(c => c.callId)).toEqual(['fixed'])
    view.rerender(<Transcript messages={messages} active={status === 'running' ? 'r' : undefined} />)
    expect(view.container.querySelector('button')).toBe(row)
    expect(view.container.textContent).not.toContain('参数校验失败')
  }
})

it('keeps consecutive rejected inputs silent through the live correction and history', () => {
  const failures = ['a', 'b', 'c'].map(id => message('dm-' + id.repeat(48), [
    call(id, 'chapter_read', { status: 'failed', argumentRejected: true, summary: '参数校验失败' }),
  ]))
  const view = render(<Transcript messages={failures} active="r" />)
  expect(view.container.textContent).not.toContain('参数校验失败')
  for (const status of ['running', 'success'] as const) {
    const messages = [...failures, message('dm-' + 'd'.repeat(48), [call('ok', 'chapter_read', { status })])]
    const { byMessage } = projectActivityGroups(messages)
    expect(byMessage.get(failures[0].id)?.get('a')?.calls.map(c => c.callId)).toEqual(['ok'])
    view.rerender(<Transcript messages={messages} active={status === 'running' ? 'r' : undefined} />)
    expect(view.container.textContent).not.toContain('参数校验失败')
  }
})

it('does not reconcile unrelated targets or a new run with a rejected call', () => {
  const first = message('dm-' + 'a'.repeat(48), [call('bad', 'chapter_edit_range', { status: 'failed', argumentRejected: true })])
  for (const [id, run] of [['different', 'r'], ['internal-chapter-id', 'other']]) {
    const second = message('dm-' + 'b'.repeat(48), [call('later', 'chapter_edit_range', { args: { chapterId: id } })], run)
    expect(projectActivityGroups([first, second]).byMessage.get(first.id)?.get('bad')?.calls[0].callId).toBe('bad')
  }
})

it('preserves the rejected-input receipt during the live-to-history handoff', () => {
  const store = useAgentStore.getState()
  const runId = 'correct'
  const base = { runId, messageId: 'dm-' + 'a'.repeat(48), callId: 'bad', toolName: 'chapter_read', ts: '2026-11-20T10:00:00Z' }
  const fixed = { ...base, messageId: 'dm-' + 'b'.repeat(48), callId: 'ok' }
  try {
    store.beginRun(runId, '查看章节', 'session')
    store.applyEvent({ ...base, seq: 1, type: 'message.start', role: 'assistant' })
    store.applyEvent({ ...base, seq: 2, type: 'tool.call', title: '查看章节', args: {} })
    store.applyEvent({ ...base, seq: 3, type: 'tool.result', argumentRejected: true, ok: false, summary: '参数需要修正', durationMs: 1 })
    store.applyEvent({ ...fixed, seq: 4, type: 'message.start', role: 'assistant' })
    store.applyEvent({ ...fixed, seq: 5, type: 'tool.call', title: '查看章节', args: { chapterId: 'abc' } })
    store.applyEvent({ ...fixed, seq: 6, type: 'tool.result', ok: true, summary: '已查看章节', durationMs: 1 })
    const { byMessage } = projectActivityGroups(useAgentStore.getState().messages)
    const group = byMessage.get(base.messageId)?.get('bad')
    expect(group?.calls.map(c => c.status)).toEqual(['success'])
    expect(group).toBe(byMessage.get(fixed.messageId)?.get('ok'))
  } finally { store.resetRun() }
})

it.each([true, false])('paints the real opening then releases chapter progress without waiting for slow ink (same commit %s)', async together => {
  vi.useFakeTimers()
  const text = '我把这章写进当前空章，让对手在众人面前认清那批货。'
  const draft = { runId: 'r', messageId: 'a', callId: 'write' }
  const part = { type: 'text', text } as const
  const preview = call('write', 'chapter_write', { status: 'running', preparing: true, args: null, progressChars: 4 })
  const receipts = new Set<string>()
  const show = (ready: boolean) => <Transcript active="r" textRevealTargets={{ a: text }} liveToolReceiptIds={receipts}
    liveDraft={ready ? draft : undefined} messages={[message('a', ready ? [part, preview] : [part])]} />
  const view = render(show(together))
  if (!together) view.rerender(show(true))
  expect(view.container.textContent).toContain(text)
  if (together) expect(view.container.querySelector('[data-author-activity]')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(40) })
  expect(screen.getByRole('button', { name: /正在写入.*正文/ })).toBeTruthy()
  expect(view.container.textContent?.split(text)).toHaveLength(2)
})

it('completes only a matching live prefix when the preview overtakes journal deltas', () => {
  const full = '我先核对前文，再写本章。'
  const prefix = [{ type: 'text', text: '我先' }] as const
  for (const text of ['我先', '我先核对前文', full]) {
    expect(previewPreface([{ type: 'text', text }], full, true)).toEqual([{ type: 'text', text: full }])
  }
  expect(previewPreface([...prefix], full, false)).toEqual(prefix)
  expect(previewPreface([...prefix], '另一段', true)).toEqual(prefix)
  const later = [...prefix, call('read', 'chapter_read')]
  expect(previewPreface(later, full, true)).toEqual(later)
  expect(prefix[0].text).toBe('我先')
})

it.each(['plan_read', 'project_search'])('keeps the latest %s and chapter lookup moving across empty model turns', tool => {
  const id = 'dm-' + 'f'.repeat(48)
  const parts = [call('old', 'memory_search'), { type: 'text', text: '我再核对一下。' } as const,
    call('source', tool), call('last', 'chapter_read', {
      display: { kind: 'chapterRef', chapterId: 'c', title: '前一章', wordCount: 420, revision: 1 },
    })]
  const messages = [message(id, parts), message('dm-' + 'a'.repeat(48), [reasoning])]
  const view = render(<Transcript active="r" messages={messages} />)
  const moving = () => view.container.querySelectorAll('.agent-activity-label.agent-processing-shimmer')
  expect(moving()).toHaveLength(1)
  expect(moving()[0].textContent).toBe(tool === 'plan_read' ? '正在查看创作计划、查看章节' : '正在搜索前文、查看章节')
  view.rerender(<Transcript active="r" messages={[...messages, message('update', [{ type: 'text', text: '线索对上了。' }])]} />)
  expect(moving()).toHaveLength(0)
  view.rerender(<Transcript messages={messages} />)
  expect(moving()).toHaveLength(0)
})

it('keeps one plan row when the same append is corrected after a report without swallowing a different failed segment', () => {
  const batch = { writeBatchId: 'p', title: '细纲' }
  const first = call('create', 'plan_save', { args: batch, display: { kind: 'planFile', artifactId: 'doc', title: '细纲', content: '第一场' } })
  const args = { ...batch, mode: 'append', planId: 'doc', expectedContentHash: 'version-1', content: '第二场' }
  const failed = call('conflict', 'plan_save', { status: 'failed', args: { ...args, title: '场景二' } })
  const next = call('append', 'plan_save', { args: { ...args, parentPlanId: 'outline', writeBatchFinal: true },
    display: { kind: 'planDiff', title: '细纲', beforeTitle: '细纲', artifactId: 'doc', before: '第一场', after: '第一场\n\n第二场' } })
  const transcript = (part: ActivityCall) => [message('dm-' + 'a'.repeat(48), [first, part]),
    message('dm-' + 'b'.repeat(48), [{ type: 'text', text: '我补全关联信息后继续。' }, next])]
  const view = render(<Transcript active="r" messages={transcript(failed)} />)
  expect(view.container.querySelectorAll('.agent-activity-step')).toHaveLength(1)
  expect(screen.getByRole('button', { name: '已保存《细纲》' })).toBeTruthy()
  expect(screen.getByText('我补全关联信息后继续。')).toBeTruthy()
  const other = transcript({ ...failed, args: { ...args, content: '未保存的另一场' } })
  expect(projectActivityGroups(other).byMessage.get(other[0].id)?.get('create')?.unsettled).toBeTruthy()
})

it('can reopen the exact completed whole-book modification from Work activity without exposing internal status', () => {
  const args = { changeSetId: 'private-change-set', selectedPatchIds: ['private-patch'] }
  const display = { kind:'changeSet' as const, changeSetId:args.changeSetId, status:'applied' as const, patchCount: 2, selectedCount: 1, patches: [] }
  const parts = [call('replace', 'changeset_apply', { args, display, summary:'已修改' })]
  const view = render(<AuthorActivityParts parts={parts} messageId="whole-book" runActive={false} />)
  expect(view.container.textContent).not.toMatch(/\bapplied\b|private-change-set|private-patch/)
  fireEvent.click(screen.getByRole('button', {name:'已应用作品修改'}))
  expect(screen.getAllByRole('button', {name:'查看修改'})).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name:'查看修改' }))
  expect(useAgentStore.getState().toolNavigationRequest).toMatchObject({toolName:'changeset_apply', args, display})
  act(() => useAgentStore.getState().clearToolNavigationRequest())
  view.rerender(<AuthorActivityParts parts={parts} messageId="whole-book" runActive={false} readOnly />)
  expect(screen.queryByRole('button', {name:'查看修改'})).toBeNull()
  expect(useAgentStore.getState().toolNavigationRequest).toBeNull()
})