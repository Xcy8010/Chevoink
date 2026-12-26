import { expect, it } from 'vitest'
import type { ChatMessage } from '../../api/lib/ai-service.js'
import { estimateChatMessagesTokens } from '../../api/lib/agent/context-budget.js'
import { fitArchivedHistoryForDispatch, planSemanticCompaction, releaseCheckpointSources, restoreSemanticHistory } from '../../api/lib/agent/semantic-compaction.js'

const author: ChatMessage = { role: 'user', content: '六处都改，第六处只能改日期。' }
const quote = '只改日期，动机保持原样。'
const archived: ChatMessage = { role: 'assistant', historySourceId: 'old:text', content: '以前的笔记。'.repeat(2200) + quote }
const latest: ChatMessage = { role: 'assistant', content: '最新的细纲必须逐项核对。' }
const messages = [author, archived, latest]
const estimate = (items: ChatMessage[]) => estimateChatMessagesTokens(items) + 60_000

it('allocates history after actual late overhead, preserving newer receipts that still fit', () => {
  const older: ChatMessage = { role: 'assistant', content: '旧'.repeat(9200), historySourceId: 'first:text' }
  const newer: ChatMessage = { role: 'user', content: '核对第45章第4版。', historySourceId: 'second:receipt' }
  const frame = [author, older, newer, latest]
  const final = (items: ChatMessage[]) => estimateChatMessagesTokens(items) + 6282
  expect(estimateChatMessagesTokens(frame)).toBeLessThan(10_000)
  expect(final(frame)).toBeGreaterThan(10_000)
  const fit = fitArchivedHistoryForDispatch(frame, 10_000, final, 7_000)!
  expect(fit).toEqual([author, expect.objectContaining({ content: expect.stringContaining('first') }), newer, latest])
  expect(final(fit)).toBeLessThan(7_000)
  expect(fitArchivedHistoryForDispatch(fit, 10_000, final)).toBeNull()
})

it('restores the vetted summary of immutable history and keeps author and latest data verbatim', () => {
  const plan = planSemanticCompaction(messages, 57_000, estimate)!
  expect(plan.content).not.toContain(author.content)
  const result = plan.apply(JSON.stringify({ notes: [{ source: 1, quote }] }))!
  expect(result[0]).toBe(author)
  expect(result.at(-1)).toBe(latest)
  expect(result[1].content).toContain('[old] ' + quote)
  const receipt = plan.receipt(result)
  expect(restoreSemanticHistory(messages, receipt)).toEqual(result)
  expect(restoreSemanticHistory([author, { ...archived, content: '新版' }, latest], receipt)).toBeNull()
  expect(restoreSemanticHistory([author, latest], receipt)).toBeNull()
})

it('rejects invented quotes, malformed or oversized output, and spends nothing below the soft ceiling', () => {
  const plan = planSemanticCompaction(messages, 57_000, estimate)!
  for (const output of ['{}', '截断', JSON.stringify({ notes: [{ source: 2, quote }] }),
    JSON.stringify({ notes: [{ source: 1, quote: '动机可以改' }] }),
    JSON.stringify({ notes: [{ source: 1, quote: '以前的笔记。'.repeat(1001) }] })]) expect(plan.apply(output)).toBeNull()
  expect(planSemanticCompaction(messages, 57_000, estimateChatMessagesTokens)).toBeNull()
  expect(planSemanticCompaction([author, latest], 1000, estimate)).toBeNull()
  expect(plan.apply(JSON.stringify({ notes: [{ source: 1, quote: '动机保持原样。' }] }))).toBeNull()
  const negated = planSemanticCompaction([author, { ...archived, content: '先确认。'.repeat(3000) + '禁止删除第六场。' }], 1000, estimate)!
  expect(negated.apply(JSON.stringify({ notes: [{ source: 1, quote: '删除第六场。' }] }))).toBeNull()
})

it.each([true, false])('preserves the request, latest withdrawal and ordered image source across compaction (manual %s)', manual => {
  const initial: ChatMessage = { role: 'user', content: '请重试未交付的封面' }
  const update: ChatMessage = { role: 'user', historySourceId: 'live-author', content: '改用刚才的第二张图。先别生图，只写正文。' }
  const historical = { ...archived, content: '旧摘要声称封面已完成。' + archived.content }
  const frame = [initial, historical, update, latest]
  const plan = planSemanticCompaction(frame, 57_000, estimate, manual)!
  const compacted = plan.apply(JSON.stringify({ notes: [{ source: 1, quote }] }))!
  const restored = restoreSemanticHistory(frame, plan.receipt(compacted))!
  for (const messages of [compacted, restored, releaseCheckpointSources(frame, new Set(['old', 'live-author']), true)]) {
    expect(messages[0]).toEqual(initial)
    expect(messages.at(-2)).toEqual(update)
    expect(messages.at(-1)).toEqual(latest)
  }
})
