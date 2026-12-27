import { expect, it } from 'vitest'
import type { ChatMessage } from '../../api/lib/ai-service.js'
import { actionReminderStage, argumentRecoveryExhausted, argumentRepairGuidance, repeatedUnproductiveAnswer, todoCorrection, writeRepairStage } from '../../api/lib/agent/tool-turn-history.js'
import { declineBatch, pendingBatch, recordWritePart, repeatedWritePart, unfinishedBatch, writeBatchesSchema } from '../../api/lib/agent/write-batch-progress.js'
import { childHistory } from '../../api/lib/agent/runtime-child.js'
import { reportProjection, reportText } from '../../api/lib/agent/report-continuation.js'

it('pairs child tools locally, including a reused id and a rejected sibling', () => {
  const call = { id: 'shared', name: 'chapter_read', arguments: '{}' }
  const prior = { role: 'assistant' as const, content: null, toolCalls: [call] }
  const answer = { role: 'tool' as const, toolCallId: call.id, content: 'saved' }
  const pending = { ...prior, toolCalls: [{ ...call, name: 'task_send' }] }
  expect(childHistory([prior, answer, pending], true)).toEqual([prior, answer])
  expect(() => childHistory([prior, answer, pending], false)).toThrow()
  const mixed = { ...prior, toolCalls: [call, { ...call, id: 'cut', arguments: '{', incomplete: true }] }
  const cutoff = { ...answer, toolCallId: 'cut', argumentRejected: true as const }
  const projected = childHistory([mixed, answer, cutoff], false)
  expect(projected.slice(0, 2)).toEqual([prior, answer])
  expect(projected[2].content).toContain('已拒绝')
  const denied = { ...answer, toolCallId: 'cut', content: '本次未执行。只能使用当前任务授权的工具。' }
  const restricted = childHistory([mixed, answer, denied], false)
  expect(restricted[2].content).toContain(denied.content)
  expect(restricted[2].content).not.toContain('参数已拒绝')
  expect(() => childHistory([mixed, answer, { ...denied, verifiedRead: true }], false)).toThrow()
  expect(() => childHistory([answer], true)).toThrow()
  expect(() => childHistory([prior, cutoff], true)).toThrow()
})

it.each(['plan_save', 'chapter_append'])('does not close a batch on an unchanged suffix of %s', action => {
  const receipt = action === 'plan_save' ? { kind: 'planDiff', artifactId: 'x' } : { kind: 'chapterDiff', chapterId: 'x', appliedDirectly: true }
  const before = '甲\n\n乙'
  const batches = recordWritePart(undefined, action, { writeBatchId: 'story', content: before, writeBatchFinal: false },
    { ...receipt, before: '', after: before })
  const suffix = { writeBatchId: 'story', content: '乙', writeBatchFinal: true }
  const repeated = recordWritePart(batches, action, suffix, { ...receipt, before, after: before })
  expect(repeated).toBe(batches)
  expect(unfinishedBatch(repeated)?.parts).toHaveLength(1)
  expect(unfinishedBatch(recordWritePart(repeated, action, { ...suffix, content: '丙' }, { ...receipt, before, after: before + '\n丙' }))).toBeUndefined()
})

it('recovers report position after compaction and bounds repeated copies only in the model view', () => {
  const earlier = '此前已经核验的材料'.repeat(200)
  const draft = earlier + '\n\n下一节核对末项'
  const view = reportProjection(draft, 3000)
  const author = { role: 'user' as const, content: earlier }
  const restored = view([author])
  expect(restored[0]).toEqual(author)
  expect(restored[1].content).toContain('下一节核对末项')
  expect(restored[2].content).toContain('3000')
  expect(restored[2].content).toContain('【续写报告】')
  const saved = [earlier, draft].map(content => ({ role: 'assistant' as const, content }))
  expect(view(saved)).toHaveLength(3)
  expect(JSON.stringify(view(saved)).length).toBeLessThan(1500)
  expect(saved[1].content).toBe(draft)
})

it.each(['order', 'summaries', 'cached', 'memory', 'page', 'metadata'])('uses the real selectors of corrected reads (%s)', mode => {
  const history: ChatMessage[] = []
  const name = mode === 'summaries' ? 'chapter_list_summaries' : mode === 'memory' ? 'memory_search'
    : mode === 'metadata' ? 'novel_get_context' : 'chapter_read'
  for (let n = 1; n <= 8; n++) {
    const id = 'read-' + n
    const fields = mode === 'order' ? { chapterOrder: n } : mode === 'summaries' ? { aroundChapterId: 'chapter-' + n }
      : mode === 'memory' ? { query: '海港', atChapterId: 'chapter-' + n } : mode === 'page' ? { chapterId: 'c', offset: n * 200 }
      : mode === 'cached' ? { chapterId: 'c' + ' '.repeat(n), offset: 0 } : { page: n }
    const request = (valid: boolean) => ({ role: 'assistant' as const, content: null, toolCalls: [
      { id, name, arguments: JSON.stringify({ ...fields, [mode === 'summaries' ? 'count' : 'limit']: valid ? 10 : -1 }) },
    ] })
    history.push(request(false), { role: 'tool', toolCallId: id, content: '参数有误', argumentRejected: true })
    if (n < 8) history.push(request(true), { role: 'tool', toolCallId: id, content: '已读取', verifiedRead: true })
  }
  expect(argumentRecoveryExhausted(history)).toBe(mode === 'cached' || mode === 'metadata')
})

const part = { chapterId: 'A', writeBatchId: 'night', content: '天黑了。' }
const receipt = { kind: 'chapterDiff', chapterId: 'B', appliedDirectly: true }
const first = recordWritePart(undefined, 'chapter_append', part, receipt)

it('uses the actual target and a successful receipt, never a proposal or the same text from another batch', () => {
  expect(recordWritePart(undefined, 'chapter_append', part, { ...receipt, appliedDirectly: false })).toBeUndefined()
  expect(repeatedWritePart(first, 'chapter_append', part)).toBeUndefined()
  expect(repeatedWritePart(first, 'chapter_append', part, 'B')).toContain('未重复写入')
  expect(repeatedWritePart(first, 'chapter_append', { ...part, writeBatchId: 'new' }, 'B')).toBeUndefined()
  expect(repeatedWritePart(undefined, 'chapter_append', { writeBatchFinal: false })).toContain('writeBatchId')
  expect(pendingBatch(writeBatchesSchema.parse(JSON.parse(JSON.stringify(first))))?.message.content).toContain('night')
  expect(repeatedWritePart(first, 'chapter_append', { ...part, writeBatchFinal: true }, 'B')).toBeTruthy()
  const final = recordWritePart(first, 'chapter_append', { ...part, content: '灯亮了。', writeBatchFinal: true }, receipt)
  expect(pendingBatch(final)).toBeUndefined()
  expect(repeatedWritePart(final, 'chapter_append', part, 'B')).toBeTruthy()
  const changed = { ...part, content: '灯亮了！' }
  expect(repeatedWritePart(final, 'chapter_append', changed, 'B')).toContain('末段')
  expect(recordWritePart(final, 'chapter_append', changed, receipt)).toEqual(final)
  expect(repeatedWritePart(final, 'chapter_append', { ...changed, writeBatchId: 'new' }, 'B')).toBeUndefined()
})

it('does not renew a declined batch or certify its unfinished first part', () => {
  const args = { ...part, chapterId: 'B', content: '灯亮了。', writeBatchFinal: true }
  const declined = declineBatch(first, 'chapter_append', args)
  expect(pendingBatch(declined)).toBeUndefined()
  expect(unfinishedBatch(declined)?.declined).toBe(true)
  expect(repeatedWritePart(declined, 'chapter_append', args)).toContain('未获批准')
  expect(pendingBatch(declineBatch(first, 'chapter_append', part))).toBeTruthy()
})

it('keeps simultaneous plan and chapter receipts separate', () => {
  const batches = recordWritePart(first, 'plan_save', part, { kind: 'planFile', artifactId: 'B' })
  expect(batches).toHaveLength(2)
  expect(repeatedWritePart(batches, 'plan_save', part, 'B')).toBeTruthy()
  expect(pendingBatch(declineBatch(batches, 'chapter_append', part, 'B'))?.names).toEqual(['plan_save'])
})

it('joins only explicit report continuations, excluding repeated paragraphs', () => {
  expect(reportText('上文', '独立回答')).toBe('独立回答')
  expect(reportText('上文', '【续写报告】上文\n\n新段落')).toBe('上文\n\n新段落')
  expect(reportText('上文', '【续写报告】')).toBe('')
})

it('uses only complete unchanged todo batches as evidence across saved reminders', () => {
  const history: ChatMessage[] = []
  const todo = (id: string, change = false): ChatMessage[] => [
    { role: 'assistant', content: '', toolCalls: [{ id, name: 'todo_write', arguments: '{}' }] },
    { role: 'tool', toolCallId: id, content: '<tool_output tool="todo_write">\n待办清单' + (change ? '已更新' : '未变更，不清空或覆盖原清单。') + '\n</tool_output>' },
  ]
  for (let n = 0; n < 4; n++) {
    history.push({ role: 'assistant', content: '处理结果已生成。' },
      { role: 'system', content: '[执行器恢复提示 ' + 'a'.repeat(64) + '] 本任务已建立的待办仍有未完成项。' }, ...todo('call-' + n))
  }
  expect(actionReminderStage(history)).toBe(4)
  expect(todoCorrection(history).exhausted).toBe(false)
  const continued = [...history, ...todo('5'), ...todo('6'), ...todo('7')]
  expect(todoCorrection(continued).exhausted).toBe(true)
  expect(todoCorrection([...continued, ...todo('8', true)]).exhausted).toBe(false)
  expect(actionReminderStage([...history, { role: 'user', content: '换个目标' }])).toBe(0)
  expect(actionReminderStage([...history, ...todo('mismatch').slice(0, 1), ...todo('other').slice(1)])).toBe(0)
  expect(actionReminderStage([...history, { role: 'assistant', content: '待办清单未变更' }])).toBe(0)
  const read: ChatMessage[] = [
    { role: 'assistant', content: '', toolCalls: [{ id: 'c', name: 'chapter_read', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'c', content: '<tool_output tool="todo_write">\n待办清单未变更，不清空或覆盖原清单。\n</tool_output>' },
  ]
  expect(actionReminderStage([...history, ...read])).toBe(0)
})

it('recognizes the same cutoff across an empty promise, but permits new text and new author input', () => {
  const prefix = '[执行器恢复提示 ' + 'b'.repeat(64) + '] '
  const history: ChatMessage[] = [
    { role: 'assistant', content: '接下来读取' }, { role: 'system', content: prefix + '原模型输出被截断。' },
    { role: 'assistant', content: '接下来读取正文。' }, { role: 'system', content: prefix + '原回复仅承诺下一步动作。' },
  ]
  expect(repeatedUnproductiveAnswer(history, '接下来读取', 'length')).toBe(true)
  expect(repeatedUnproductiveAnswer(history, '接下来读取新章节', 'length')).toBe(false)
  expect(repeatedUnproductiveAnswer(history, '接下来读取', 'stop')).toBe(false)
  expect(repeatedUnproductiveAnswer([...history, { role: 'user', content: '从本章开始' }], '接下来读取', 'length')).toBe(false)
})

it('keeps a repair strategy across cached reads but respects new pages and changed source text', () => {
  const messages: ChatMessage[] = []
  for (let index = 0; index < 5; index++) {
    const id = 'outline-' + index
    messages.push({ role: 'assistant', content: '', toolCalls: [
      { id, name: 'plan_read', arguments: JSON.stringify({ planId: 'folder', limit: 100 + index }) },
    ] }, { role: 'tool', toolCallId: id, verifiedRead: true, content: (index % 2 ? '[系统] 重复调用已拦截，本次没有执行。相同工具与参数在当前状态已成功执行，请使用以下既有结果推进下一项；不要重试未变化的目标。\n' : '') + '目录第一节' },
    { role: 'assistant', content: '接下来检查。' }, { role: 'system', content: argumentRepairGuidance })
  }
  expect(writeRepairStage(messages)).toBe(5)
  const next = (offset: number, content: string): ChatMessage[] => [...messages, {
    role: 'assistant', content: '', toolCalls: [{ id: 'new', name: 'plan_read', arguments: JSON.stringify({ planId: 'folder', offset }) }],
  }, { role: 'tool', toolCallId: 'new', verifiedRead: true, content }]
  expect(writeRepairStage(next(0, '目录第一节'))).toBe(5)
  expect(writeRepairStage(next(500, '目录第一节'))).toBe(0)
  expect(writeRepairStage(next(0, '目录第一节修订'))).toBe(0)
  expect(writeRepairStage([...messages, { role: 'user', content: '先看第二章。' }])).toBe(0)
})
