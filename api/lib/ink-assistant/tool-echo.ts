import { isDeepStrictEqual } from 'node:util'
import type { Message } from './model.js'

export const historyClarification = '请用具体的词查找之前的对话。'

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function parse(text: string) {
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

// Compare a whole provider answer only to this draft's server receipts.
// Never unwrap a field supplied by the model, or parse embedded code/prose.
export function toolEcho(answer: string, messages: Message[]): { hint?: string } | undefined {
  if (!answer || !messages.some(m => m.role === 'tool')) return
  const calls = new Map(messages.flatMap(m => m.role === 'assistant' ? m.tool_calls ?? [] : [])
    .map(call => [call.id, call.function]))
  // A malformed invocation can arrive as just the tail of its name
  // and closing delimiter. Require the matching native receipt.
  if (answer.endsWith('">') && answer.includes('_') && messages.some(m =>
    m.role === 'tool' && m.tool_call_id && calls.get(m.tool_call_id)?.name.endsWith(answer.slice(0, -2)))) return {}
  const echoed = parse(answer)
  if (!echoed || typeof echoed !== 'object') return
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'tool') continue
    const actual = parse(message.content)
    const call = message.tool_call_id && calls.get(message.tool_call_id)
    if (call && call.name === 'ink_find' && object(actual) && actual.status === 'failed' &&
        object(actual.data) && actual.data.error === 'invalid_arguments' && typeof actual.data.提示 === 'string' &&
        Object.keys(actual).length === 2 && Object.keys(actual.data).length === 2) {
      // Older lookup replies lacked only the error category. The hint
      // and every remaining field must still match at the original depth.
      const legacy = { status: actual.status, data: { 提示: actual.data.提示 } }
      if (isDeepStrictEqual(echoed, actual) || isDeepStrictEqual(echoed, legacy)) {
        const args = parse(call.arguments)
        // The history lookup has a user-facing clarification. Never
        // forward schema diagnostics or unrestricted tool payloads.
        return actual.data.提示 === historyClarification && i === messages.length - 1 && object(args) && args.area === 'history' &&
          Object.keys(args).every(key => ['area', 'keyword', 'book', 'session', 'titleOnly', 'current'].includes(key)) &&
          !(args.current && args.book) ? { hint: historyClarification } : {}
      }
    }
    if (isDeepStrictEqual(actual, echoed)) return {}
  }
}
