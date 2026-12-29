import { randomUUID } from 'node:crypto'
import type { ToolCall } from '../../api/lib/ink-assistant/model.js'
import { receipt, type fixture } from './ink-assistant.fixture.js'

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
