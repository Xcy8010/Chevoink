import { z } from 'zod'
import type { Response } from 'undici'
import { SseDataDecoder } from '../ai-sse.js'
import { createResponsesToolFrameAdapter } from '../ai-responses-tools.js'

const chunk = z.object({
  id: z.string().trim().min(1).max(256).optional(),
  error: z.unknown().optional(), usage: z.unknown().nullish(),
  choices: z.array(z.object({
    index: z.literal(0).optional(), finish_reason: z.string().nullish(),
    delta: z.object({
      content: z.string().nullish(), reasoning_content: z.string().nullish(), refusal: z.string().nullish(),
      tool_calls: z.array(z.object({
        index: z.number().int().min(0).max(7), id: z.string().max(256).optional(),
        type: z.literal('function').optional(), function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional(),
      })).max(8).optional(),
    }).optional(),
  })).max(1).optional(),
})
const event = z.object({ type: z.string(), response: z.object({ id: z.string().trim().min(1).max(256), status: z.string().optional() }).passthrough().optional() })

// Only aggregate an authoritative provider receipt. SSE comment, heartbeat,
// gateway headers and local dispatch are not model acceptance. Partial tool
// arguments never leave this function or execute before terminal metering.
export async function readInkStream(response: Response, responses: boolean, received?: () => Promise<void>): Promise<unknown> {
  if (!response.body) throw Error('Missing assistant stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const native = responses ? createResponsesToolFrameAdapter(true) : undefined
  const calls = new Map<number, { type: 'function'; id: string; function: { name: string; arguments: string } }>()
  let id: string | undefined, answer = '', refusal = '', finish: string | undefined, usage: unknown, error: unknown
  let completed = false, started = false, result: unknown, size = 0
  let notice: Promise<void> | undefined
  const bind = (next?: string) => {
    if (!next) return
    if (id && id !== next) throw Error('Conflicting assistant stream identifier')
    id = next
  }
  const frames = new SseDataDecoder(data => {
    if (!data.trim() || completed) return
    if (data.trim() === '[DONE]') {
      completed = true
      return
    }
    const payload: unknown = JSON.parse(data)
    if (native) {
      const frame = event.parse(payload)
      bind(frame.response?.id)
      // Responses emits an authoritative in_progress event, or actual text,
      // reasoning and function fragments. A created/queued event alone is not.
      const delta = native(payload)
      if (id && (frame.type === 'response.in_progress' && frame.response?.status === 'in_progress' ||
          delta?.choices?.some(c => !!(c.delta.content || c.delta.reasoning_content || c.delta.tool_calls?.length)))) started = true
      if (['response.completed', 'response.incomplete', 'response.failed', 'response.cancelled'].includes(frame.type)) {
        if (!frame.response || !id) throw Error('Missing assistant stream receipt')
        result = delta?.error
          ? { ...frame.response, error: delta.error } : frame.response
        completed = true
      }
      if (frame.type === 'error' && !result) throw Error('Assistant stream failed')
      return
    }
    const frame = chunk.parse(payload)
    bind(frame.id)
    if (frame.error != null) { error = frame.error; completed = true; if (frame.usage != null) usage = frame.usage; return }
    const choice = frame.choices?.[0], delta = choice?.delta
    if (choice?.finish_reason) finish = choice.finish_reason
    if (delta?.content) answer += delta.content
    if (delta?.refusal) refusal += delta.refusal
    for (const fragment of delta?.tool_calls ?? []) {
      const call = calls.get(fragment.index) ?? { type: 'function' as const, id: '', function: { name: '', arguments: '' } }
      if (fragment.id) {
        if (call.id && call.id !== fragment.id) throw Error('Conflicting assistant tool identifier')
        call.id = fragment.id
      }
      if (fragment.function?.name && call.function.name !== fragment.function.name) call.function.name += fragment.function.name
      if (fragment.function?.arguments) call.function.arguments += fragment.function.arguments
      calls.set(fragment.index, call)
    }
    if (id && (delta?.content || delta?.reasoning_content || delta?.refusal || delta?.tool_calls?.some(c =>
      c.id || c.function?.name || c.function?.arguments))) started = true
    // Some providers emit interim usage. Only the terminal choice or a later
    // final usage frame can settle the original hold.
    if (finish && frame.usage != null) usage = frame.usage
  })
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) { frames.push(decoder.decode(), true); break }
      size += next.value.byteLength
      if (size > 4 * 1024 * 1024) throw Error('Assistant stream exceeds bounded receipt')
      frames.push(decoder.decode(next.value, { stream: true }))
      if (started && !notice && received) {
        // Start the single acknowledgement on a real delta. Backpressure on
        // this independent write must not stop reception of the paid stream.
        notice = Promise.resolve().then(received).catch(() => {})
      }
      if (completed) break
    }
    if (native) {
      if (!result) throw Error('Incomplete assistant stream')
      return result
    }
    if (!id || usage == null || (!finish && error == null)) throw Error('Incomplete assistant stream')
    return { id, usage, ...(error != null && { error }), choices: [{ finish_reason: finish ?? 'error',
      message: { content: answer, ...(refusal && { refusal }), tool_calls: [...calls].sort(([a], [b]) => a - b).map(([, call]) => call) } }] }
  } finally {
    // Cancellation closes the reader immediately. After a terminal event,
    // transport teardown must not hold an already validated receipt hostage.
    const closing = reader.cancel().catch(() => {})
    if (!completed) await closing
    reader.releaseLock()
    // Keep acknowledgement ordered before settlement or failure recovery.
    if (notice) await notice
  }
}
