// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { AgentMessageParts, ToolDisplayRenderer } from '../../src/features/studio/agent/components/AgentMessageParts'
import type { AgentMessagePart, AgentToolDisplayPayload } from '../../shared/contracts/index.js'

afterEach(cleanup)
it('distinguishes a completed assessment with remaining advisory from applied advice', () => {
  render(<AgentMessageParts parts={[tool({ ...quality, status: 'passed', findings: [{ ...quality.findings[0], severity: 'advisory' }] })]} streaming={false} runActive />)
  expect(screen.getByText('检查完成 · 1 条建议')).toBeTruthy()
  expect(screen.queryByText('通过')).toBeNull()
})
it('distinguishes equal length changed text from a true unchanged write', () => {
  const display: AgentToolDisplayPayload = { kind: 'chapterDiff', chapterId: 'chapter', chapterTitle: '合成章', before: '甲句。', after: '乙句。', appliedDirectly: true, revision: 2 }
  const view = render(<AgentMessageParts parts={[tool(display)]} streaming={false} runActive />)
  expect(screen.getByText('等长修改')).toBeTruthy()
  expect(screen.getByText('已写入')).toBeTruthy()
  view.rerender(<AgentMessageParts parts={[tool({ ...display, after: display.before })]} streaming={false} runActive />)
  expect(screen.getByText('正文未变化')).toBeTruthy()
  expect(screen.queryByText('已写入')).toBeNull()
})

const continuity: Extract<AgentToolDisplayPayload, { kind: 'storyCompiler' }> = {
  kind: 'storyCompiler', phase: 'check', title: '连续性检查', detail: '发现需要核对的问题',
  errorCount: 4, warningCount: 6, items: ['错误：人物状态与前章冲突', '警告：时间线需要核对'],
}
const quality: Extract<AgentToolDisplayPayload, { kind: 'qualityReport' }> = {
  kind: 'qualityReport', reportId: 'report', chapterId: 'chapter', chapterRevision: 2,
  status: 'needs_repair', repairRound: 0,
  findings: [{ id: 'finding', signal: 'explanation', label: '重复解释', severity: 'warning',
    evidence: '他再次解释了刚刚发生的事。', explanation: '叙述重复了已呈现的动作。',
    suggestion: '删去重复说明。', disposition: 'pending' }],
}
function tool(display: AgentToolDisplayPayload): Extract<AgentMessagePart, { type: 'tool-call' }> {
  return { type: 'tool-call', callId: display.kind, toolName: display.kind === 'storyCompiler' ? 'story_compiler_check' : 'quality_analyze',
    title: display.kind === 'storyCompiler' ? '连续性检查' : '人类感质量检查', status: 'success',
    summary: '检查报告已取得', args: { chapterId: 'chapter' }, display }
}

it.each([true, false])('keeps report summaries visible and details folded in an open execution block (active=%s)', runActive => {
  render(<AgentMessageParts parts={[tool(continuity), tool(quality)]} streaming={false} runActive={runActive} summaryExpanded />)
  expect(screen.getByText('检查 · 发现需要核对的问题')).toBeTruthy()
  expect(screen.getByText('4 错误')).toBeTruthy()
  expect(screen.getByText('质量报告 · r2 · 1 条证据')).toBeTruthy()
  expect(screen.getByText('1 条需关注')).toBeTruthy()
  expect(screen.getAllByText('检查报告已取得')).toHaveLength(2)
  expect(screen.queryByText(continuity.items[0])).toBeNull()
  expect(screen.queryByText(continuity.items[1])).toBeNull()
  expect(screen.queryByText(quality.findings[0].evidence)).toBeNull()
  expect(screen.getByRole('button', { name: '展开检查详情' }).getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByRole('button', { name: '展开质量报告' }).getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('button', { name: '展开工具详情' })).toBeNull()
})

it('expands and folds each real report with one click, independently of the other report', async () => {
  render(<AgentMessageParts parts={[tool(continuity), tool(quality)]} streaming={false} runActive />)
  const checkButton = screen.getByRole('button', { name: '展开检查详情' })
  const qualityButton = screen.getByRole('button', { name: '展开质量报告' })
  fireEvent.click(checkButton)
  expect(checkButton.getAttribute('aria-expanded')).toBe('true')
  expect(document.getElementById(checkButton.getAttribute('aria-controls')!)?.textContent).toContain(continuity.items[0])
  expect(screen.getByText(continuity.items[1])).toBeTruthy()
  expect(screen.queryByText(quality.findings[0].evidence)).toBeNull()
  fireEvent.click(qualityButton)
  expect(qualityButton.getAttribute('aria-expanded')).toBe('true')
  expect(document.getElementById(qualityButton.getAttribute('aria-controls')!)?.textContent).toContain(quality.findings[0].evidence)
  expect(screen.getByText(quality.findings[0].label)).toBeTruthy()
  expect(screen.getByText(quality.findings[0].explanation)).toBeTruthy()
  expect(screen.getByText(`最小修法：${quality.findings[0].suggestion}`)).toBeTruthy()
  fireEvent.click(qualityButton)
  expect(qualityButton.getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByText(quality.findings[0].evidence).closest('[aria-hidden="true"]')).toBeTruthy()
  await waitFor(() => expect(screen.queryByText(quality.findings[0].evidence)).toBeNull())
  expect(screen.getByText(continuity.items[0])).toBeTruthy()
  fireEvent.click(checkButton)
  expect(checkButton.getAttribute('aria-expanded')).toBe('false')
  await waitFor(() => expect(screen.queryByText(continuity.items[0])).toBeNull())
})

it('renders old chapter progress codes and saved revisions as factual author-facing details', () => {
  const raw = '连续性报告：missing；人类感质量报告：incomplete；提纲一致性：stale'
  render(<>
    <ToolDisplayRenderer authorActivity display={{ kind: 'storyCompiler', phase: 'prepare', title: '章节桥',
      detail: raw, items: ['第 3 章；当前正文尚未提交', raw] }} />
    <ToolDisplayRenderer authorActivity display={{ kind: 'storyCompiler', phase: 'commit', title: '章节已提交',
      detail: 'r6', items: ['保留意见 0 条'] }} />
  </>)
  fireEvent.click(screen.getByRole('button', { name: '展开章节进展' }))
  fireEvent.click(screen.getByRole('button', { name: '展开保存详情' }))
  expect(screen.getByText('第 3 章；当前正文尚未提交')).toBeTruthy()
  expect(screen.getByText('章节衔接：尚未检查')).toBeTruthy()
  expect(screen.getByText('行文自然度：检查未完成')).toBeTruthy()
  expect(screen.getByText('提纲一致性：需按最新版核对')).toBeTruthy()
  expect(screen.getByText('已保存正文第 6 版')).toBeTruthy()
  expect(screen.queryByText(/missing|incomplete|stale|保留意见 0 条/)).toBeNull()
})

it('supports keyboard focus, Enter expansion and Space collapse', async () => {
  const user = userEvent.setup()
  render(<AgentMessageParts parts={[tool(quality)]} streaming={false} runActive />)
  const button = screen.getByRole('button', { name: '展开质量报告' })
  await user.tab()
  expect(document.activeElement).toBe(button)
  await user.keyboard('{Enter}')
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText(quality.findings[0].evidence)).toBeTruthy()
  await user.keyboard(' ')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(button)
})

it('does not auto-open a report when its running tool receives an error-filled result', () => {
  const finished = tool(continuity)
  const view = render(<AgentMessageParts parts={[{ ...finished, status: 'running', display: undefined, summary: undefined }]} streaming={false} runActive />)
  expect(screen.getByText('执行中…')).toBeTruthy()
  view.rerender(<AgentMessageParts parts={[finished]} streaming={false} runActive />)
  expect(screen.queryByText('执行中…')).toBeNull()
  expect(screen.getByText('4 错误')).toBeTruthy()
  expect(screen.queryByText(continuity.items[0])).toBeNull()
  expect(screen.getByRole('button', { name: '展开检查详情' }).getAttribute('aria-expanded')).toBe('false')
})

it('keeps failures and prose visible with a factual analysis summary and folded report details', async () => {
  const view = render(<AgentMessageParts parts={[
    { type: 'reasoning', text: '先核对章节状态。' },
    { ...tool(quality), status: 'failed', summary: '质量检查失败，请稍后重试' },
    { type: 'text', text: '已保存本章正文。' },
  ]} streaming={false} runActive />)
  expect(screen.getByText('质量检查失败，请稍后重试')).toBeTruthy()
  expect(screen.getByText('人类感质量检查未完成：质量检查失败，请稍后重试')).toBeTruthy()
  expect(view.container.querySelectorAll('[data-agent-analysis]')).toHaveLength(1)
  expect(screen.getByRole('button', { name: '任务进度' }).getAttribute('aria-expanded')).toBe('false')
  expect(view.container.querySelector('.max-h-44')).toBeNull()
  expect(await screen.findByText('已保存本章正文。')).toBeTruthy()
  expect(screen.queryByText(quality.findings[0].evidence)).toBeNull()
})

it('shows a passed empty report summary and allows its empty-result detail to be opened', () => {
  render(<AgentMessageParts parts={[tool({ ...quality, status: 'passed', findings: [] })]} streaming={false} runActive />)
  expect(screen.getByText('质量报告 · r2 · 0 条证据')).toBeTruthy()
  expect(screen.getByText('检查完成')).toBeTruthy()
  expect(screen.queryByText('没有发现可定位的问题。')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '展开质量报告' }))
  expect(screen.getByText('没有发现可定位的问题。')).toBeTruthy()
})


it('shows a proposed commit as preparation without claiming execution or saved state', () => {
  const check = { ...tool(quality), status: 'running' as const, display: undefined, summary: undefined }
  const commit = { type: 'tool-call' as const, callId: 'commit', toolName: 'chapter_bridge_commit', title: '提交章节终态', status: 'running' as const, preparing: true }
  const view = render(<AgentMessageParts parts={[check, commit]} streaming runActive />)
  expect(screen.getAllByText('执行中…')).toHaveLength(1)
  expect(screen.getByText('准备中…')).toBeTruthy()
  expect(screen.getByText('保存章节进展')).toBeTruthy()
  expect(screen.queryByText('已完成')).toBeNull()
  expect(view.container.querySelectorAll('[data-agent-call-id="commit"]')).toHaveLength(1)
  view.rerender(<AgentMessageParts parts={[tool(quality), { ...commit, preparing: false }]} streaming={false} runActive />)
  expect(screen.queryByText('准备中…')).toBeNull()
  expect(screen.getAllByText('执行中…')).toHaveLength(1)
})

it('shows chapter and plan replacement with the same theme-adaptive diff row classes', () => {
  const chapter = { kind: 'chapterDiff' as const, chapterId: 'c', chapterTitle: '章', before: '旧稿', after: '新稿', appliedDirectly: true, revision: 2 }
  const plan = { kind: 'planDiff' as const, artifactId: 'p', title: '计划', beforeTitle: '计划', before: '旧计划', after: '新计划' }
  const ui = render(<><ToolDisplayRenderer display={chapter} authorActivity/><ToolDisplayRenderer display={plan} authorActivity/></>)
  for (const button of screen.getAllByRole('button', { name: '查看修改' })) fireEvent.click(button)
  const removed = [...ui.container.querySelectorAll('.agent-diff-row[data-kind="removed"]')]
  const added = [...ui.container.querySelectorAll('.agent-diff-row[data-kind="added"]')]
  expect(removed.map(row => row.textContent)).toEqual(['旧稿', '旧计划'])
  expect(added.map(row => row.textContent)).toEqual(['新稿', '新计划'])
  expect(removed.every(row => !row.className.includes('line-through') && !row.className.includes('rose-50'))).toBe(true)
})

it('preserves the old content beyond 300 lines of a tool change', () => {
  const before = Array.from({length: 301}, (_, index) => 'old' + index).join('\n')
  const after = Array.from({length: 301}, (_, index) => 'new' + index).join('\n')
  const ui = render(<ToolDisplayRenderer display={{ kind: 'chapterDiff', chapterId: 'c', chapterTitle: '章', before, after, appliedDirectly: true }} authorActivity/>)
  fireEvent.click(screen.getByRole('button', { name: '查看修改' }))
  expect(ui.container.querySelector('.agent-diff-row[data-kind="removed"]')?.textContent).toBe('old0')
  fireEvent.click(screen.getByText(/展开完整修改/))
  expect(ui.container.querySelectorAll('.agent-diff-row[data-kind="removed"]')).toHaveLength(301)
  expect(ui.container.querySelectorAll('.agent-diff-row[data-kind="added"]')).toHaveLength(301)
  expect(screen.getByText('old300')).toBeTruthy()
  expect(screen.getByText('new300')).toBeTruthy()
})

it.each([
  ['light', '#ffe7e3', '#e3f6e9'],
  ['dark', '#3a201a', '#203125'],
])('uses the same real %s palette for viewer and tool-card changed lines', (theme, red, green) => {
  const style = document.createElement('style')
  const viewerCss = readFileSync('src/features/studio/components/viewer-lines.css', 'utf8')
  style.textContent = viewerCss.split('\n').filter(line => line.includes(':is(.vl-row,.agent-diff-row)[data-kind=')).join('\n')
  document.head.append(style)
  try {
    const ui = render(<div className={theme}>
      <div className="vl-row" data-kind="removed" /><div className="vl-row" data-kind="added" />
      <ToolDisplayRenderer display={{ kind: 'chapterDiff', chapterId: 'c', chapterTitle: '章', before: 'old', after: 'new', appliedDirectly: true }} authorActivity/>
    </div>)
    fireEvent.click(screen.getByRole('button', { name: '查看修改' }))
    for (const row of ui.container.querySelectorAll('[data-kind="removed"]')) expect(getComputedStyle(row).getPropertyValue('--wash').trim()).toBe(red)
    for (const row of ui.container.querySelectorAll('[data-kind="added"]')) expect(getComputedStyle(row).getPropertyValue('--wash').trim()).toBe(green)
  } finally { style.remove() }
})
