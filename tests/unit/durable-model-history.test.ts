
import { expect, it } from 'vitest'
import type { ChatMessage } from '../../api/lib/ai-service.js'
import { projectDurableModelHistory } from '../../api/lib/agent/runtime-model-history.js'
import { toProviderMessages } from '../../api/lib/agent/tool-turn-history.js'
import { COLLABORATION_MARKER, projectModelCollaborationFacts, withDraftDeliveryGuidance } from '../../api/lib/agent/writing-collaboration.js'

const raw = '这一段保留精确作者原文。'.repeat(250)
const user: ChatMessage = { role: 'user', content: '请保留角色名，替换旧标题。' }
function round(id: string, name: string, revision?: number, reasoning?: string, resultHash = 'a'.repeat(64)): ChatMessage[] {
  return [{ role: 'assistant', content: null, reasoning, toolCalls: [{ id, name,
    arguments: JSON.stringify(name === 'chapter_append' ? { content: raw, chapterId: 'chapter' } : {}) }] },
  { role: 'tool', toolCallId: id, content: raw, historyReceipt: { operationId: id, resultHash, summary: name,
    ...(revision === undefined ? {} : { target: { kind: 'chapter', id: 'chapter', revision } }),
    assistant: { revision: 5, hash: 'b'.repeat(64), messageIndex: 1 } } }]
}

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
