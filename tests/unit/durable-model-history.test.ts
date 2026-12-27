import { chapterReadBudget, estimateChatMessagesTokens } from '../../api/lib/agent/context-budget.js'
import { repeatedUnproductiveAnswer } from '../../api/lib/agent/tool-turn-history.js'
import { expect, it } from 'vitest'
import type { ChatMessage } from '../../api/lib/ai-service.js'
import { isInPlaceCorrection, lastTurnSavedDraft, recoveringEmptyTurn } from '../../api/lib/agent/tool-turn-history.js'
import { projectDurableModelHistory, trackModelHistoryReceipt } from '../../api/lib/agent/runtime-model-history.js'

it('does not resend a spent reasoning-only turn or remove real calls and continuation instructions', () => {
  const retry = { role: 'system' as const, content: '[执行器恢复提示 digest] 原模型输出被截断。' }
  const silent = { role: 'assistant' as const, content: '', reasoning: 'x'.repeat(8192) }
  const spoken = { ...silent, content: '我会核对船的吃水。' }
  const native = { ...silent, toolCalls: [{ name: 'chapter_read', id: 'a', arguments: '{}' }] }
  const source = [silent, retry, spoken, retry, native, retry, silent]
  expect(projectDurableModelHistory(source, false)).toEqual(source.slice(1))
  expect(source[0]).toBe(silent)
  const next = { ...retry, content: retry.content.replace('digest', 'next') }
  expect(projectDurableModelHistory([silent, retry, silent, next], false)).toEqual([next])
  expect(recoveringEmptyTurn([silent, retry])).toBe(true)
  for (const turn of [spoken, native]) expect(recoveringEmptyTurn([turn, retry])).toBe(false)
})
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
import { draftCutoffRecovery, argumentRepairGuidance, argumentRepairTools, correctingToolInput, nativeRepairTools, pendingDraftRepair, requestedRepairTools, toProviderMessages, truncatedPlanRepair, withArgumentRepair } from '../../api/lib/agent/tool-turn-history.js'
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

it.each(['chapter_edit_range', 'memory_save', 'plan_save', 'todo_write', 'web_read', 'skill_load'])('keeps correcting each fresh %s rejection, including after a reminder', name => {
  const history: ChatMessage[] = []
  for (const id of ['one', 'two', 'three', 'four']) {
    history.push({ role: 'assistant', content: null, toolCalls: [{ id, name, arguments: JSON.stringify({ badField: id }) }] },
      { role: 'tool', toolCallId: id, content: '字段错误，本次未执行', argumentRejected: true })
    expect(argumentRepairTools(history)).toEqual([name])
    expect(nativeRepairTools(history)).toEqual([name])
    expect(pendingDraftRepair(history)?.reminded).not.toBe(true)
    if (id === 'two') history.push({ role: 'assistant', content: '没有执行' }, { role: 'system', content: argumentRepairGuidance })
  }
  expect(nativeRepairTools([...history, user])).toEqual([])
  expect(nativeRepairTools([...history, ...round('ok', name)])).toEqual([])
})

it('keeps silent guidance without forcing identical or alternating invalid calls', () => {
  const history: ChatMessage[] = []
  const reject = (id: string, args: string) => {
    history.push({ role: 'assistant', content: null, toolCalls: [{ id, name: 'chapter_read', arguments: args }] },
      { role: 'tool', toolCallId: id, content: '无效参数', argumentRejected: true })
    expect(argumentRepairTools(history)).toEqual(['chapter_read'])
    expect(withArgumentRepair(history, true).at(-1)?.content).toContain('重新生成完整参数')
    return correctingToolInput(history)
  }
  expect(reject('same', '{"a":1,"b":2}')).toBe(true)
  expect(reject('same', '{"b":4}')).toBe(true)
  expect(reject('new', '{ "b":2, "a":1 }')).toBe(false)
  expect(reject('newer', '{"b":4}')).toBe(false)
  expect(reject('last', '{"b":5}')).toBe(true)
  expect(reject('other', '{"b":5}')).toBe(false)
  history.push(user)
  expect(reject('next', '{"b":5}')).toBe(true)
})

it('replans short and alternating cutoffs without losing the latest rejection or mutating receipts', () => {
  const history: ChatMessage[] = []
  function reject(text: string) {
    const id = String(history.length)
    history.push({ role: 'assistant', content: null, toolCalls: [{ id, name: 'chapter_append', arguments: text, incomplete: true }] },
      { role: 'tool', toolCallId: id, content: '未执行', argumentRejected: true })
    return draftCutoffRecovery(history)
  }
  for (let i = 0; i < 12; i++) {
    const recovery = reject('{"content":"')
    expect(recovery?.replan).toBe(i > 0)
  }
  const sent = withArgumentRepair(history, true)
  expect(sent).toHaveLength(3)
  expect(sent.at(-2)).toMatchObject({ toolCallId: '22', argumentRejected: true })
  expect(history).toHaveLength(24)
  for (let i = 0; i < 12; i++) expect(reject('内容' + i)?.replan).toBe(false)
  for (let i = 0; i < 12; i++) {
    history.push(...round('read-' + i, 'chapter_read'))
    reject(i % 2 ? 'A' : 'B')
  }
  expect(draftCutoffRecovery(history)?.replan).toBe(true)
  history.push({ role: 'assistant', content: null, toolCalls: [{ id: 'new', name: 'chapter_read', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'new', content: '更新后的原稿', verifiedRead: true })
  expect(draftCutoffRecovery(history)?.guidance).toContain('已取得参考回执')
  expect(reject('C')?.replan).toBe(false)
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
  expect(truncatedPlanRepair(pendingDraftRepair([partial, result]))).toBe(true)
  expect(truncatedPlanRepair(pendingDraftRepair([{ ...partial, toolCalls: [{ ...cut, incomplete: false }] }, result]))).toBe(false)
  expect(truncatedPlanRepair(pendingDraftRepair([{ ...partial, toolCalls: [{ ...cut, name: 'chapter_write' }] }, result]))).toBe(false)
  expect(truncatedPlanRepair(pendingDraftRepair([partial, { ...result, toolCallId: 'other' }]))).toBe(false)
  expect(truncatedPlanRepair(pendingDraftRepair([partial, result, ...round('saved', 'plan_save')]))).toBe(false)
  const plain: ChatMessage = { role: 'tool', toolCallId: 'read', content: '读取成功' }
  expect(pendingDraftRepair([partial, result, read[0], plain])).toBeUndefined()
  expect(pendingDraftRepair([partial, result, read[0], { ...plain, verifiedRead: true }])?.names).toEqual(['plan_save'])
  expect(pendingDraftRepair([...mixed, ...read])).toEqual({ names: ['plan_save'], truncated: true, reminded: false })
  const reminder: ChatMessage = { role: 'system', content: argumentRepairGuidance }
  const again: ChatMessage[] = [...mixed, ...read, { role: 'assistant', content: '未完成' }, reminder]
  expect(nativeRepairTools(again)).toEqual(['plan_save'])
  const emptyTurn: ChatMessage[] = [{ role: 'assistant', content: null },
    { role: 'system', content: '[执行器恢复提示 ' + 'a'.repeat(64) + '] 原模型输出被截断。' }]
  expect(pendingDraftRepair([...mixed, ...emptyTurn, ...emptyTurn])?.names).toEqual(['plan_save'])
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
    role: 'system', content: COLLABORATION_MARKER + '\n原目标：' + user.content + '\n当前章节：' + revision,
  })
  const intent: ChatMessage = { role: 'user', content: user.content + '\n\n题材手法' }
  const compact: ChatMessage = { role: 'system', content: COLLABORATION_MARKER + '\n原目标：' + user.content + '\n当前章节：[]' }
  const changed = [system, compact, { role: 'user' as const, content: '现在只检查本章' }, ...evidence]
  expect(projectModelCollaborationFacts(changed)).toEqual(changed)
  const once = projectModelCollaborationFacts([system, compact, intent, ...evidence])
  expect(once.at(-1)?.content).not.toContain('原目标：')
  expect(once.at(-1)?.content).toContain('当前章节：[]')
  expect(once[1]).toEqual(intent)
  const first = projectModelCollaborationFacts([system, facts(1), user, ...evidence])
  const second = projectModelCollaborationFacts([system, facts(2), user, ...evidence])
  expect(first.slice(0, -1)).toEqual(second.slice(0, -1))
  const resume: ChatMessage = { role: 'system', content: '继续上次的任务。' }
  expect(projectModelCollaborationFacts([system, facts(2), user, ...evidence, resume])).toEqual([...second, resume])
  const interrupted = [system, facts(2), user, ...evidence, user, resume]
  expect(projectModelCollaborationFacts(interrupted)).toEqual(interrupted)
  const provider = toProviderMessages(second)
  expect(provider.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'tool', 'system'])
  expect(second.at(-2)).toEqual(evidence.at(-1))
  expect(second.at(-1)).toMatchObject({
    role: 'system', content: COLLABORATION_MARKER + '\n当前章节：2',
  })
  expect(projectModelCollaborationFacts([system, facts(1), user])).toEqual([system, facts(1), user])
})


it('keeps the author update beside the last native batch, never in the recorded conversation', () => {
  const facts = { role: 'system' as const, content: COLLABORATION_MARKER + '\n原目标：' + user.content + '\n当前章节：第五版' }
  const memory = { role: 'system' as const, content: '[本章补记 chapter] 核对原任务。' }
  const write = round('a', 'chapter_append', 5)
  const review: ChatMessage[] = [{ role: 'assistant', content: null, toolCalls: [{ id: 'b', name: 'quality_analyze', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'b', content: '复查结果' }]
  for (const batch of [write, [...write, ...review]]) {
    const source = [facts, user, ...batch]
    const before = structuredClone(source)
    const sent = toProviderMessages(projectModelCollaborationFacts(source, true))
    const cue = sent.at(-1)
    expect(cue?.role).toBe('system')
    expect(cue?.content).toContain('同轮先在 content')
    expect(cue?.content).toContain('作者要求省略')
    expect(cue?.content).toContain('同组续写')
    expect(cue?.content).toContain('转补记也要说')
    expect(sent.slice(0, -1)).toEqual(toProviderMessages([user, ...batch]))
    expect(projectModelCollaborationFacts(source).at(-1)?.content).toBe(COLLABORATION_MARKER + '\n当前章节：第五版')
    const resumed = toProviderMessages(projectModelCollaborationFacts([...source, memory], true))
    expect(resumed).toEqual([...sent, memory])
    expect(cue?.content).not.toContain('原目标：')
    expect(source).toEqual(before)
  }
  const rejected = { ...review[1], argumentRejected: true }
  const partial: ChatMessage = { role: 'assistant', content: null,
    toolCalls: ['b', 'c'].map(id => ({ id, name: 'quality_analyze', arguments: '{}' })) }
  for (const batch of [[...write, user], [review[0], rejected], [partial, review[1]], [...review, ...round('d', 'memory_save')]]) {
    expect(projectModelCollaborationFacts([facts, user, ...batch], true)).toEqual(projectModelCollaborationFacts([facts, user, ...batch]))
  }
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

it.each(['skill_load', 'volume_list', 'plan_read'])('only deduplicates confirmed repeat %s receipts with a usable reader', name => {
  const old = round('old', name)
  const middle = ['1', '2', '3', '4'].flatMap(id => round(id, 'other', undefined, undefined, id.repeat(64)))
  const original = [user, ...old, ...middle, ...round('new', name)]
  const projected = projectDurableModelHistory(original, true)
  expect(projected.slice(0, -2)).toEqual(original.slice(0, -2))
  expect(projected.at(-1)?.content).toContain('"operationId":"new"')
  expect(estimateChatMessagesTokens(projected)).toBeLessThan(estimateChatMessagesTokens(original))
  expect(projectDurableModelHistory([user, ...old, ...round('later', name)], true).at(-1)?.content).toContain('完全一致')
  expect(projectDurableModelHistory(original, false)).toBe(original)
  const changed = [user, ...old, ...middle, ...round('new', name, undefined, undefined, 'f'.repeat(64))]
  expect(projectDurableModelHistory(changed, true)).toEqual(changed)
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

it('keeps the first identical chapter read and references repeated evidence without losing a tool pair', () => {
  const first = round('one', 'chapter_read', 7)
  const repeat = round('repeat', 'chapter_read', 7)
  const updated = round('updated', 'chapter_read', 8)
  const source = [user, ...first, ...repeat, ...updated]
  const sent = projectDurableModelHistory(source, true)
  expect(sent.slice(0, 3)).toEqual(source.slice(0, 3))
  expect(sent[4]).toMatchObject({ role: 'tool', toolCallId: 'repeat', content: expect.stringContaining('完全一致') })
  expect(sent[4].content).not.toContain(raw)
  expect(sent.slice(-2)).toEqual(updated)
  expect(source[4].content).toBe(raw)
  expect(projectDurableModelHistory(source, false)).toBe(source)
})

it('does not move unchanged chapter evidence across the archive cutoff as the conversation grows', () => {
  const source = [user, ...Array.from({length: 7}, (_, i) => round('read' + i, 'chapter_read', 7)).flat()]
  const sent = projectDurableModelHistory(source, true)
  expect(sent.slice(0, 9)).toEqual(projectDurableModelHistory(source.slice(0, 9), true))
  expect(sent[2].content).toBe(raw)
  expect(sent.filter(message => message.content === raw)).toHaveLength(1)
  expect(source.filter(message => message.content === raw)).toHaveLength(7)
})

it('reuses only identical visible pages and catalogs, even across alternative chapter selectors', () => {
  const a = round('a', 'chapter_read', 2)
  const b = round('b', 'chapter_read', 2)
  if (b[0].role === 'assistant') b[0].toolCalls![0].arguments = '{"chapterOrder":2}'
  const c = round('c', 'novel_get_context')
  const d = round('d', 'novel_get_context')
  const history = [user, ...a, ...b, ...c, ...d]
  const projected = projectDurableModelHistory(history, true)
  expect(projected[2].content).toBe(raw)
  expect(projected[4].content).toContain('完全一致')
  expect(projected[6].content).toBe(raw)
  expect(projected[8].content).toContain('目录或摘要')
  if (d[1].role === 'tool') d[1].content += '新章节'
  expect(projectDurableModelHistory(history, true)[8]).toBe(d[1])
})

it('retires old pages under pressure without dropping the current edition, reasoning or native tool pairs', () => {
  const reads = Array.from({ length: 12 }, (_, i) => {
    const items = round('read' + i, 'chapter_read', 1, i === 1 ? 'provider reasoning' : undefined)
    const out = items[1]
    if (i === 11 && out.role === 'tool') out.content += '下一页'
    if (out.role === 'tool') out.historyReceipt!.target!.id = i === 0 ? 'chapter11' : 'chapter' + i
    return items
  })
  const source = [user, ...reads.flat()]
  const projected = projectDurableModelHistory(source, true, 1)
  expect(projected[2].content).toBe(raw)
  expect(projected[4].content).toBe(raw)
  expect(projected[6].content).toContain('"operationId":"read2"')
  expect(projected[6].content).not.toContain(raw)
  expect(projected.slice(-8)).toEqual(source.slice(-8))
  expect(projectDurableModelHistory(source, false, 1)).toBe(source)
  expect(toProviderMessages(projected).filter(m => m.role === 'tool')).toHaveLength(12)
  expect(JSON.stringify(projected).length).toBeLessThan(JSON.stringify(source).length * 0.7)
})

it('offers targeted editing only after a matching committed write in the latest turn', () => {
  const write: ChatMessage = { role: 'assistant', content: '', toolCalls: [{ name: 'chapter_write', id: 'a', arguments: '{}' }] }
  const result: ChatMessage = { role: 'tool', toolCallId: 'a', content: '', historyReceipt: {
    operationId: 'op', resultHash: 'f'.repeat(64), target: { kind: 'chapter', id: 'chapter', revision: 3 },
  } }
  expect(lastTurnSavedDraft([write, result, { role: 'system', content: 'facts' }], 'chapter')).toBe(true)
  expect(lastTurnSavedDraft([write, result], 'other')).toBe(false)
  const read: ChatMessage = { ...write, toolCalls: [{ name: 'chapter_read', id: 'a', arguments: '{}' }] }
  const spent: ChatMessage = { role: 'assistant', content: '', reasoning: 'bound' }
  expect(lastTurnSavedDraft([write, result, read, result, spent], 'chapter')).toBe(true)
  expect(lastTurnSavedDraft([write, { ...result, historyReceipt: undefined }, read, result], 'chapter')).toBe(false)
  expect(lastTurnSavedDraft([write, result, read, { ...result, historyReceipt: { ...result.historyReceipt!,
    target: { kind: 'chapter', id: 'other', revision: 2 } } }], 'chapter')).toBe(false)
  const failed = { ...result, historyReceipt: undefined, argumentRejected: true as const }
  expect(lastTurnSavedDraft([write, result, write, failed], 'chapter')).toBe(false)
  expect(lastTurnSavedDraft([write, result, user], 'chapter')).toBe(false)
})

it('keeps only the direct same-target retry silent and leaves a new report visible', () => {
  const call = { id: 'a', name: 'chapter_edit_range', arguments: '{"chapterId":"one"}' }
  const history: ChatMessage[] = [{ role: 'assistant', content: '我压紧这段。', toolCalls: [call] },
    { role: 'tool', content: '重叠', toolCallId: 'a', argumentRejected: true }]
  expect(isInPlaceCorrection(history, [{ ...call, id: 'b' }])).toBe(true)
  expect(isInPlaceCorrection([{ role: 'assistant', content: null, toolCalls: [call] }, history[1]], [call])).toBe(false)
  expect(isInPlaceCorrection(history, [{ ...call, arguments: '{"chapterId":"two"}' }])).toBe(false)
  expect(isInPlaceCorrection(history, [{ ...call, name: 'chapter_read' }])).toBe(false)
  expect(isInPlaceCorrection(history, [])).toBe(false)
  expect(isInPlaceCorrection([...history, user], [call])).toBe(false)
})

it('narrows outline recovery only across consecutive empty executor turns', () => {
  const pair = [{ role: 'assistant', content: '' }, { role: 'system', content: '[执行器恢复提示 abc] 继续' }] as const
  const history = [...pair, ...pair]
  expect(recoveringEmptyTurn(history)).toBe(true)
  expect(recoveringEmptyTurn([...history, { role: 'user', content: '换个角度' }])).toBe(false)
  for (const intent of ['outline', 'chapter'] as const) {
    const recovered = withDraftDeliveryGuidance([user], intent, 8192, true)
    expect(recovered.slice(0, -1)).toEqual(withDraftDeliveryGuidance([user], intent, 8192))
    expect(recovered.at(-1)?.content).toContain('上一轮没有交付')
  }
})

it('limits settled empty recovery across saved frames while allowing new author input and tool progress', () => {
  const silent: ChatMessage = { role: 'assistant', content: '', reasoning: 'x'.repeat(8192) }
  const prompt: ChatMessage = { role: 'system', content: '[执行器恢复提示 abc] 继续' }
  const before = [user, silent, prompt]
  expect(repeatedUnproductiveAnswer([user], '', 'length')).toBe(false)
  expect(repeatedUnproductiveAnswer(structuredClone(before), ' ', 'length')).toBe(true)
  expect(repeatedUnproductiveAnswer([...before, { role: 'system', content: '任务状态' }], '', 'stop')).toBe(true)
  expect(repeatedUnproductiveAnswer([...before, user], '', 'length')).toBe(false)
  expect(repeatedUnproductiveAnswer([...before, ...round('step', 'chapter_read')], '', 'length')).toBe(false)
  expect(repeatedUnproductiveAnswer(before, '有效进展', 'length')).toBe(false)
  const partial: ChatMessage[] = [user, { role: 'assistant', content: '第一段' }, prompt]
  expect(repeatedUnproductiveAnswer(partial, '第一段', 'length')).toBe(true)
  expect(repeatedUnproductiveAnswer(partial, '第二段', 'length')).toBe(false)
  expect(repeatedUnproductiveAnswer(partial, '第一段', 'stop')).toBe(false)
})

it('gives chapter writing more backread space than planning without expanding small windows', () => {
  expect(chapterReadBudget(228000, 'outline')).toBe(24000)
  expect(chapterReadBudget(228000, 'chapter')).toBe(40000)
  expect(chapterReadBudget(12000, 'outline')).toBe(chapterReadBudget(12000, undefined))
})

it('measures a stable request prefix and exact repeated read savings without touching the source', () => {
  const first = [user, ...['plan_read', 'skill_load', 'volume_list'].flatMap(name => round(name, name))]
  const all = [...first, ...['plan_read', 'skill_load', 'volume_list'].flatMap(name => round(name + '2', name))]
  const original = structuredClone(all)
  const projected = projectDurableModelHistory(all, true)
  const before = estimateChatMessagesTokens(all), after = estimateChatMessagesTokens(projected)
  console.info('synthetic-read-reuse', { before, after, prefix: estimateChatMessagesTokens(first) })
  expect(after).toBeLessThan(before * 0.65)
  expect(projected.slice(0, first.length)).toEqual(first)
  expect(all).toEqual(original)
  expect(projectDurableModelHistory(all, false)).toBe(all)
})

it('does not send serialized pseudo-calls back to the provider and preserves genuine tool pairs', () => {
  const reply = '我会继续。'
  const fake = reply + '\n\n```tool_call\n{"name":"chapter_create","arguments":{"title":"下一章"}}\n```'
  const messages: ChatMessage[] = [
    { role: 'user', content: fake },
    { role: 'assistant', content: fake },
    { role: 'system', content: '仅用真实工具继续。' },
    { role: 'assistant', content: fake, toolCalls: [{ id: 'real', name: 'chapter_read', arguments: '{"chapterId":"existing"}' }] },
    { role: 'tool', toolCallId: 'real', content: '真实回执' },
  ]
  const sent = toProviderMessages(messages)
  expect(sent[0].content).toBe(fake)
  expect(sent[1].content).toBe(reply)
  expect(sent[3]).toMatchObject({ content: reply, tool_calls: [{ id: 'real', function: { name: 'chapter_read' } }] })
  expect(sent[4]).toMatchObject({ role: 'tool', tool_call_id: 'real', content: '真实回执' })
  expect(messages[1].content).toBe(fake)
})
it('keeps a local question and the selected item in history without inventing a native provider turn', () => {
  const question = { question: '请选择', options: [{ label: '第二张', coverAssetId: 'b' }, { label: '暂不应用' }] }
  const local: ChatMessage[] = [
    { role: 'assistant', content: null, coverSelectionSource: 'cover-id', toolCalls: [
      { id: 'pick_cover-id', name: 'ask_user', arguments: JSON.stringify(question) },
    ] },
    { role: 'tool', toolCallId: 'pick_cover-id', content: '已选第二张 b' },
  ]
  const original = structuredClone(local)
  for (const binding of [undefined, true, 'responses-key'] as const) {
    const wire = toProviderMessages(local, binding)
    expect(wire).toEqual([{ role: 'user', content: expect.stringContaining('已选第二张 b') }])
    expect(JSON.parse(String(wire[0].content).split('\n').at(-1)!)).toEqual([{
      callId: 'pick_cover-id', toolName: 'ask_user', protocolStatus: 'local_question', question, receipts: ['已选第二张 b'],
    }])
  }
  expect(local).toEqual(original)
})

it('projects only unbound tool rounds as records when a reasoning route needs original reasoning', () => {
  const calls = (id: string) => [{ id, name: 'chapter_read', arguments: '{}' }]
  const history: ChatMessage[] = [
    { role: 'assistant', content: null, toolCalls: calls('a'), reasoning: 'native-proof' },
    { role: 'tool', toolCallId: 'a', content: '原始回执' },
    { role: 'assistant', content: '先核对正文', toolCalls: calls('b') },
    { role: 'tool', toolCallId: 'b', content: '未保存' },
    { role: 'assistant', content: null, toolCalls: calls('c'), reasoning: '' },
    { role: 'tool', toolCallId: 'c', content: '已保存第 3 章' },
  ]
  const wire = toProviderMessages(history, undefined, false, true)
  expect(wire.filter(m => m.tool_calls)).toEqual([expect.objectContaining({ reasoning_content: 'native-proof' })])
  expect(wire.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['a'])
  expect(wire.slice(2)).toEqual([{ role: 'assistant', content: '先核对正文' },
    { role: 'user', content: expect.stringContaining('未保存') }, { role: 'user', content: expect.stringContaining('已保存第 3 章') }])
  expect(toProviderMessages(history).filter(m => m.role === 'tool')).toHaveLength(3)
})

it('keeps the question paired to a short answer on old reasoning histories and budgets its actual projection', async () => {
  const { estimateProviderMessagesTokens, estimateTextTokens } = await import('../../api/lib/agent/context-budget.js')
  const question = { question: '保留原来的章节标题吗？', options: ['是', '否'] }
  const messages: ChatMessage[] = [
    { role: 'assistant', content: null, toolCalls: [{ id: 'ask', name: 'ask_user', arguments: JSON.stringify(question) }] },
    { role: 'tool', toolCallId: 'ask', content: '作者的回答：是' },
  ]
  const wire = toProviderMessages(messages, undefined, false, true)
  expect(wire).toEqual([{ role: 'user', content: expect.stringContaining('作者的回答：是') }])
  expect(JSON.parse(String(wire[0].content).split('\n').at(-1)!)).toEqual([{
    callId: 'ask', toolName: 'ask_user', protocolStatus: 'tool_history', question, receipts: ['作者的回答：是'],
  }])
  expect(estimateProviderMessagesTokens(messages, false, true)).toBe(estimateTextTokens(JSON.stringify(wire)))
})

it('keeps malformed history stable even on an explicitly selected thinking route', () => {
  const messages: ChatMessage[] = [
    { role: 'assistant', content: null, toolCalls: [
      { id: 'partial', name: 'chapter_append', arguments: '{}', incomplete: true },
      { id: 'old', name: 'chapter_write', arguments: '{"x":1,}' },
    ] },
    { role: 'tool', toolCallId: 'partial', content: '未执行' },
    { role: 'tool', toolCallId: 'old', content: '已保存' },
  ]
  const wire = toProviderMessages(messages, undefined, false, true)
  expect(wire).toEqual(toProviderMessages(messages))
  expect(wire[1]).toMatchObject({ role: 'user', content: expect.stringContaining('已保存') })
  expect(wire.some(message => message.role === 'tool' || message.tool_calls)).toBe(false)
})
