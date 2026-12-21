
import { expect, it } from 'vitest'
import type { ChatMessage } from '../../api/lib/ai-service.js'
import { projectDurableModelHistory, trackModelHistoryReceipt } from '../../api/lib/agent/runtime-model-history.js'
it('removes an echoed time only from the outbound assistant copy, preserving source and user text', () => {
  const marker = '[服务端历史发言时间：2026-12-19T22:14:28.374Z（UTC）]\n'
  const messages: ChatMessage[] = [{ role: 'user', content: marker + '时间' }, { role: 'assistant', content: marker + '我先看一下。' }]
  for (const archive of [true, false]) {
    const sent = projectDurableModelHistory(messages, archive)
    expect(sent[0]).toBe(messages[0])
    expect(sent[1].content).toBe('我先看一下。')
    expect(messages[1].content).toBe(marker + '我先看一下。')
  }
})

import { fitDraftOutputTokens } from '../../api/lib/agent/context-budget.js'
import { argumentRepairGuidance, argumentRepairTools, nativeRepairTools, pendingDraftRepair, requestedRepairTools, toProviderMessages, withArgumentRepair } from '../../api/lib/agent/tool-turn-history.js'
import { COLLABORATION_MARKER, projectModelCollaborationFacts, withDraftDeliveryGuidance } from '../../api/lib/agent/writing-collaboration.js'

it.each(['plan_save', 'chapter_append', 'todo_write', 'memory_search', 'web_read'])('regenerates only a confirmed unexecuted %s request without leaking broken arguments', name => {
  const input: ChatMessage[] = [{ role: 'assistant', content: null, toolCalls: [{ id: 'cut', name, arguments: '{"content":"残留草稿', incomplete: true }] },
    { role: 'tool', toolCallId: 'cut', content: '本次未执行', argumentRejected: true }]
  expect(argumentRepairTools(input)).toEqual([name])
  expect(withArgumentRepair(input, false)).toBe(input)
  const sent = toProviderMessages(withArgumentRepair(projectDurableModelHistory(input, true), true))
  if (name === 'plan_save') expect(sent.at(-1)?.content).toContain('planKind=detail')
  const recovery: ChatMessage[] = [...input, { role: 'assistant', content: '无法继续' }, { role: 'system', content: '[执行器恢复提示 hash] ' + argumentRepairGuidance }]
  expect(requestedRepairTools(recovery)).toEqual([name])
  expect(argumentRepairTools([...recovery, ...input])).toEqual([])
  expect(argumentRepairTools([...input, { role: 'system', content: argumentRepairGuidance }, ...input])).toEqual([])
  expect(sent.at(-1)).toMatchObject({ role: 'system', content: expect.stringContaining('重新生成完整参数') })
  expect(JSON.stringify(sent)).not.toMatch(/残留草稿|禁止补齐参数后执行|argumentRejected/)
  expect(argumentRepairTools(input.slice(0, 1))).toEqual([])
  expect(argumentRepairTools([input[0], { role: 'tool', toolCallId: 'cut', content: '本次未执行' }])).toEqual([])
  expect(argumentRepairTools([...input, { role: 'user', content: '暂停' }])).toEqual([])
  expect(argumentRepairTools([...input, ...input])).toEqual([])
  expect(argumentRepairTools([...input, { role: 'tool', toolCallId: 'ok', content: '已成功' }])).toEqual([])
})

it('fits a truncated draft to the declared capacity and the actual remaining window', () => {
  expect(fitDraftOutputTokens(128000, 8192, 20000, 32000, false)).toBe(8192)
  expect(fitDraftOutputTokens(128000, 8192, 20000, undefined, true)).toBe(8192)
  expect(fitDraftOutputTokens(128000, 8192, 20000, 32000, true)).toBe(16384)
  expect(fitDraftOutputTokens(128000, 8192, 110000, 32000, true)).toBe(11600)
  expect(fitDraftOutputTokens(128000, 8192, 20000, 12000, true)).toBe(12000)
})

it('carries a rejected draft through confirmed reads only and avoids resending failed reasoning', () => {
  const cut = { id: 'cut', name: 'plan_save', arguments: '{"title":"合成', incomplete: true }
  const partial: ChatMessage = { role: 'assistant', content: '我会保存。', reasoning: '无效推理'.repeat(500), toolCalls: [cut] }
  const result: ChatMessage = { role: 'tool', toolCallId: 'cut', content: '本次未执行', argumentRejected: true }
  const read = round('read', 'plan_read')
  const mixed: ChatMessage[] = [{ ...partial, toolCalls: [cut, { id: 'read', name: 'plan_read', arguments: '{}' }] }, result, read[1]]
  expect(argumentRepairTools(mixed)).toEqual(['plan_save'])
  const plain: ChatMessage = { role: 'tool', toolCallId: 'read', content: '读取成功' }
  expect(pendingDraftRepair([partial, result, read[0], plain])).toBeUndefined()
  expect(pendingDraftRepair([partial, result, read[0], { ...plain, verifiedRead: true }])?.names).toEqual(['plan_save'])
  expect(pendingDraftRepair([...mixed, ...read])).toEqual({ names: ['plan_save'], truncated: true, reminded: false })
  const reminder: ChatMessage = { role: 'system', content: argumentRepairGuidance }
  const again: ChatMessage[] = [...mixed, ...read, { role: 'assistant', content: '未完成' }, reminder]
  expect(nativeRepairTools(again)).toEqual(['plan_save'])
  expect(nativeRepairTools([...again, partial, result])).toEqual([])
  expect(pendingDraftRepair([...again, ...read])?.reminded).toBe(true)
  expect(pendingDraftRepair([...again, ...round('saved', 'plan_save')])).toBeUndefined()
  expect(pendingDraftRepair([...mixed, { role: 'user', content: '暂停' }])).toBeUndefined()
  expect(pendingDraftRepair([...mixed, { role: 'tool', toolCallId: 'unknown', content: '未确认' }])).toBeUndefined()
  expect(JSON.stringify(toProviderMessages([partial, result]))).not.toContain('无效推理')
  expect(JSON.stringify(toProviderMessages(mixed))).toContain('无效推理')
  expect(partial.reasoning).toHaveLength(2000)
})

const raw = '这一段保留精确作者原文。'.repeat(250)
const user: ChatMessage = { role: 'user', content: '请保留角色名，替换旧标题。' }
function round(id: string, name: string, revision?: number, reasoning?: string, resultHash = 'a'.repeat(64)): ChatMessage[] {
  return [{ role: 'assistant', content: null, reasoning, toolCalls: [{ id, name,
    arguments: JSON.stringify(name === 'chapter_append' ? { content: raw, chapterId: 'chapter' } : {}) }] },
  { role: 'tool', toolCallId: id, content: raw, historyReceipt: { operationId: id, resultHash, summary: name,
    ...(revision === undefined ? {} : { target: { kind: 'chapter', id: 'chapter', revision } }),
    assistant: { revision: 5, hash: 'b'.repeat(64), messageIndex: 1 } } }]
}

it('shares only identical visible memory cards and preserves changed facts, evidence and the original receipts', () => {
  const card = '[characterCard] 船夫（ID：boat）：' + raw + '\n  来源：chapter:first@1'
  const changed = card.replace('@1', '@2')
  const newFact = card.replace('这一段', '另一段')
  const second = '[itemCard] 船（ID：ship）：' + raw
  const search = (id: string, cards: string[]) => {
    const [call, output] = round(id, 'memory_search', undefined, undefined, id.repeat(64))
    return [call, { ...output, content: '<tool_output tool="memory_search">\n' + cards.join('\n') + '\n</tool_output>' }] as ChatMessage[]
  }
  const messages = [user, ...search('a', [card]), ...search('b', [card, second]), ...search('c', [changed, newFact, second])]
  const before = structuredClone(messages)
  const result = projectDurableModelHistory(messages, true)
  expect(result[2]).toBe(messages[2])
  expect(result[4].content).not.toContain(card)
  expect(result[4].content).toContain('ID：boat')
  expect(result[4].content).toContain('"operationId":"b"')
  expect(result[4].content).toContain(second)
  expect(result[6].content).toContain(changed)
  expect(result[6].content).toContain(newFact)
  expect(result[6].content).not.toContain(second)
  expect(messages).toEqual(before)
  for (const intermediate of [changed, card.replace(raw, '未上船')]) {
    const versions = [...search('a', [card]), ...search('b', [intermediate]), ...search('c', [card])]
    expect(projectDurableModelHistory(versions, true)[5].content).toContain(card)
  }
  expect(projectDurableModelHistory(messages, false)).toBe(messages)
  const removed = messages.slice(3)
  expect(projectDurableModelHistory(removed, true)[1].content).toContain(card)
})

it('releases an older exact repeat and preserves original observations, recent tool pairs and author text', () => {
  const old = round('original', 'memory_search')
  const current = round('latest', 'memory_search')
  const middle = ['1', '2', '3', '4'].flatMap(id => round(id, 'other', undefined, undefined, id.repeat(64)))
  const source = [user, ...old, ...middle, ...current]
  const projected = projectDurableModelHistory(source, true)
  expect(projected[0]).toBe(user)
  expect(projected[2].content).toContain('"operationId":"original"')
  expect(projected[2].content).not.toContain(raw)
  expect(projected.slice(-2)).toEqual(current)
  expect(source[2]).toBe(old[1])
  expect(source[2].content).toBe(raw)
  expect(projectDurableModelHistory(source, false)).toBe(source)
  expect(toProviderMessages(projected).filter(message => message.role === 'tool')).toHaveLength(6)
})

it('keeps provider reasoning and recent or incomplete work intact while retiring replaced chapter reads', () => {
  const thinking = round('reasoning', 'chapter_read', 1, 'prior assistant reasoning')
  const old = round('old', 'chapter_read', 1)
  const write = round('write', 'chapter_append', 2)
  const middle = ['1', '2', '3', '4'].flatMap(id => round(id, 'other', undefined, undefined, id.repeat(64)))
  const incomplete: ChatMessage = { role: 'assistant', content: null, toolCalls: [{ id: 'wait', name: 'chapter_append', arguments: '{}' }] }
  const source = [user, ...thinking, ...old, ...write, ...middle, incomplete]
  const projected = projectDurableModelHistory(source, true)
  expect(projected.slice(1, 3)).toEqual(thinking)
  expect(projected[4].content).toContain('"operationId":"old"')
  expect(projected[5]).toMatchObject({ role: 'user', content: expect.stringContaining('"revision":2') })
  expect(projected[5].content).not.toContain(raw)
  expect(source[5]).toBe(write[0])
  expect(projected.at(-1)).toBe(incomplete)
})


it('keeps a stable prefix and sends chapter facts with the tool result, without resubmitting the author request', () => {
  const system: ChatMessage = { role: 'system', content: '写作方式保持不变。' }
  const evidence = round('one', 'chapter_read', 1)
  const facts = (revision: number): ChatMessage => ({
    role: 'system', content: COLLABORATION_MARKER + '\n原目标：' + user.content + '\n当前版本：' + revision,
  })
  const first = projectModelCollaborationFacts([system, facts(1), user, ...evidence])
  const second = projectModelCollaborationFacts([system, facts(2), user, ...evidence])
  expect(first.slice(0, -1)).toEqual(second.slice(0, -1))
  const provider = toProviderMessages(second)
  expect(provider.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'tool'])
  expect(second.at(-1)).toMatchObject({
    ...evidence.at(-1), content: evidence.at(-1)?.content + '\n\n' + COLLABORATION_MARKER + '\n当前版本：2',
  })
  expect(projectModelCollaborationFacts([system, facts(1), user])).toEqual([system, facts(1), user])
})


it('places draft guidance once in the stable prefix and keeps the author prompt and tool result intact', () => {
  const first: ChatMessage = { role: 'system', content: '写作方式' }
  const messages = [first, user, ...round('read', 'chapter_read', 1)]
  const chapter = withDraftDeliveryGuidance(messages, 'chapter')
  const outline = withDraftDeliveryGuidance(messages, 'outline')
  expect(chapter[0]).toBe(first)
  expect(chapter[1]).toMatchObject({ role: 'system', content: expect.stringContaining('行动完成及结果') })
  expect(outline[1]).toMatchObject({ role: 'system', content: expect.stringContaining('篇幅不足时补情节') })
  expect(chapter.slice(2)).toEqual(messages.slice(1))
  expect(withDraftDeliveryGuidance(messages, undefined)).toBe(messages)
})

it.each(['skill_load', 'volume_list'])('only deduplicates confirmed repeat %s receipts with a usable reader', name => {
  const old = round('old', name)
  const middle = ['1', '2', '3', '4'].flatMap(id => round(id, 'other', undefined, undefined, id.repeat(64)))
  const original = [user, ...old, ...middle, ...round('new', name)]
  const projected = projectDurableModelHistory(original, true)
  expect(projected[2].content).toContain('"operationId":"old"')
  expect(projected.at(-1)?.content).toBe(raw)
  expect(projectDurableModelHistory(original, false)).toBe(original)
  const changed = [user, ...old, ...middle, ...round('new', name, undefined, undefined, 'f'.repeat(64))]
  expect(projectDurableModelHistory(changed, true)[2].content).toBe(raw)
})

it('retires a confirmed long plan body but keeps version, receipt, decision, recent work and archive evidence', () => {
  expect(trackModelHistoryReceipt('plan_save')).toBe(true)
  const saved = round('segment', 'plan_save')
  if (saved[0].role !== 'assistant' || saved[1].role !== 'tool') throw Error('invalid fixture')
  saved[0].content = '按原定计划继续第二幕。'
  saved[0].toolCalls![0].arguments = JSON.stringify({ title: '大纲', content: raw, mode: 'append' })
  saved[1].content = 'planId=plan-1，contentHash=' + 'a'.repeat(64)
  const recent = ['1', '2', '3', '4'].flatMap(id => round(id, 'other'))
  const input = [user, ...saved, ...recent]
  const before = structuredClone(input)
  const projected = projectDurableModelHistory(input, true)
  expect(projected[1]).toMatchObject({ role: 'assistant', content: saved[0].content })
  expect(projected[2].content).toContain(saved[1].content)
  expect(projected[2].content).toContain('"operationId":"segment"')
  expect(projected[2].content).toContain('"messageIndex":1')
  expect(projected[2].content).not.toContain(raw)
  expect(projected.slice(-8)).toEqual(recent)
  expect(input).toEqual(before)
  expect(projectDurableModelHistory(input, false)).toBe(input)
  expect(projectDurableModelHistory(input.slice(0, -2), true)).toEqual(input.slice(0, -2))
  saved[1].historyReceipt = undefined
  expect(projectDurableModelHistory(input, true)).toBe(input)
})

it('preserves an idempotent plan acknowledgement without promoting a result hash to a plan version', () => {
  const [request, response] = round('known', 'plan_save')
  if (request.role !== 'assistant' || response.role !== 'tool') throw Error('invalid fixture')
  request.toolCalls![0].arguments = JSON.stringify({ planId: 'draft', mode: 'append', content: raw })
  response.content = 'planId=draft 的末尾已有本次完整小节。继续下一节，不要重复追加，也不能据此声称整份计划完成。'
  const recent = ['1', '2', '3', '4'].flatMap(id => round(id, 'other'))
  const [entry] = projectDurableModelHistory([request, response, ...recent], true)
  const record = JSON.parse(String(entry.content).split('\n').at(-1)!)
  expect(record.source).toEqual(response.historyReceipt!.assistant)
  expect(record.writes[0]).toMatchObject({ tool: 'plan_save', operationId: 'known', observation: response.content })
  expect(record.writes[0]).not.toHaveProperty('contentHash')
  expect(record.writes[0]).not.toHaveProperty('planHash')
})

it.each([['chapter_review_batch', 'continuity_validate'], ['memory_save', 'importance']])('corrects only confirmed pre-execution rejection of %s', (name, hint) => {
  const messages: ChatMessage[] = [{ role: 'assistant', content: null, toolCalls: [{ id: 'a', name, arguments: '{}' }] },
    { role: 'tool', toolCallId: 'a', content: '校验失败', argumentRejected: true }]
  expect(withArgumentRepair(messages, true).at(-1)?.content).toContain(hint)
  messages[1] = { role: 'tool', toolCallId: 'a', content: '校验失败' }
  expect(withArgumentRepair(messages, true).at(-1)?.content).not.toContain(hint)
})
