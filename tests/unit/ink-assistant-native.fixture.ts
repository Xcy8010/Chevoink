import { randomUUID } from 'node:crypto'
import { beginLongAnswer, compareMaterials, firstMessage } from '../../api/lib/ink-assistant/message-tool.js'
import { nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'
import type { ToolCall } from '../../api/lib/ink-assistant/model.js'
import { receipt, type fixture } from './ink-assistant.fixture.js'

// Keep the full ordered business catalog assertion. Only the public
// messaging protocol differs on a full-budget first turn. A no-read
// journal can still publish an independent reply to plain author text.
export function expectedFirstTools() {
  const business = nativeTools().filter(tool => tool.function.name !== 'assistant_message_send')
  return [beginLongAnswer, compareMaterials, firstMessage, ...business]
}

// Explicit provider protocol only. Never inspect a user message or fabricate
// a tool result. The service executes, meters and journals each nominated step.
export function nativeCall(name: string, args: object = {}): ToolCall {
  return { id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

export function discover(...names: string[]) {
  return nativeCall('ink_tools', { names })
}

export function queueTools(f: ReturnType<typeof fixture>, rounds: ToolCall[][], answer?: string) {
  for (const calls of rounds) f.post.mockResolvedValueOnce({ ...receipt(''), calls })
  if (answer !== undefined) f.post.mockResolvedValueOnce(receipt(answer))
}
