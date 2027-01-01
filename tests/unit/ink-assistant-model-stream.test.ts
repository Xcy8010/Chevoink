import { describe, expect, it, vi } from 'vitest'
import { Response } from 'undici'
import { readInkStream } from '../../api/lib/ink-assistant/model-stream.js'
import { modelReply } from '../../api/lib/ink-assistant/model.js'

const encoder = new TextEncoder()
const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n'
const usage = { prompt_tokens: 11, completion_tokens: 7 }
const response = (text: string) => new Response(text, { headers: { 'content-type': 'text/event-stream' } })

describe('Ink streaming receipt without early tool execution', () => {
  it('reports the first actual model delta before the final text and meter; role/heartbeat alone are not read', async () => {
    let control!: ReadableStreamDefaultController<Uint8Array>
    const network = new ReadableStream<Uint8Array>({ start(c) { control = c } })
    const sent = (text: string) => control.enqueue(encoder.encode(text))
    const read = vi.fn(async () => {})
    let terminal = false
    const result = readInkStream(new Response(network), false, read).then(value => { terminal = true; return modelReply(value, false) })
    sent(': heartbeat\n\n' + frame({ id: 'model-id', choices: [{ delta: { role: 'assistant' }, finish_reason: null }] }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(read).not.toHaveBeenCalled()
    sent(frame({ id: 'model-id', choices: [{ delta: { reasoning_content: 'actual thought' } }] }).slice(0, -1))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(read).not.toHaveBeenCalled()
    sent('\n')
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    expect(terminal).toBe(false)
    sent(frame({ id: 'model-id', choices: [{ delta: { content: '第一句' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) +
      frame({ id: 'model-id', choices: [{ delta: { content: '，第二句' }, finish_reason: 'stop' }] }) +
      frame({ id: 'model-id', choices: [], usage }) + 'data: [DONE]\n\n')
    expect(await result).toMatchObject({ receipt: 'model-id', answer: '第一句，第二句', usage: { input: 11, output: 7 } })
    expect(read).toHaveBeenCalledOnce()
  })

  it('drains the provider during a slow read acknowledgement but waits for its ordering before returning a receipt', async () => {
    const started = Promise.withResolvers<void>(), persisted = Promise.withResolvers<void>()
    const notify = vi.fn(async () => { started.resolve(); await persisted.promise })
    const frames = [
      frame({ id: 'stream', choices: [{ delta: { content: '真正' } }] }),
      frame({ id: 'stream', choices: [{ delta: { content: '的回答' }, finish_reason: 'stop' }] }),
      frame({ id: 'stream', choices: [], usage }) + 'data: [DONE]\n\n',
    ]
    const pull = vi.fn((c: ReadableStreamDefaultController<Uint8Array>) => {
      const item = frames.shift()
      if (item) c.enqueue(encoder.encode(item))
      else c.close()
    })
    const body = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 })
    const resolved = vi.fn()
    const reply = readInkStream(new Response(body), false, notify).then(data => resolved(modelReply(data, false)))
    try {
      await started.promise
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(pull).toHaveBeenCalledTimes(3)
      expect(notify).toHaveBeenCalledOnce()
      expect(resolved).not.toHaveBeenCalled()
    } finally {
      persisted.resolve()
      await reply
    }
    expect(resolved).toHaveBeenCalledWith(expect.objectContaining({
      receipt: 'stream', answer: '真正的回答', usage: expect.objectContaining({ input: 11, output: 7 }),
    }))
  })

  it('accepts a fragmented activity heading only with the completed tool receipt', async () => {
    const call = { type: 'function', id: 'count', function: { name: 'account_books_count', arguments: '{}' } }
    const messages = [
      { delta: { reasoning_content: '<activity-title>核对隐藏材料</activity-title>' } },
      { delta: { content: '<activity-ti' } },
      { delta: { content: 'tle>统计作品数量</activity-title>' } },
      { delta: { tool_calls: [{ index: 0, ...call }] }, finish_reason: 'tool_calls' },
    ].map(choice => frame({ id: 'books', choices: [choice] })).join('')
    const result = await readInkStream(response(messages + frame({ id: 'books', choices: [], usage }) + 'data: [DONE]\n\n'), false)
    expect(modelReply(result, false)).toMatchObject({ answer: '', activityTitle: '统计作品数量', calls: [call] })
    await expect(readInkStream(response(messages), false)).rejects.toThrow('Incomplete assistant stream')
  })

  it('still rejects a broken stream while the read marker is pending, even if that write fails', async () => {
    const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>()
    const sent = vi.fn(async () => { started.resolve(); await gate.promise; throw Error('read marker failed') })
    const feed = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(frame({ id: 'broken', choices: [{ delta: { content: '半条' } }] })))
        c.enqueue(encoder.encode('data: {partial\n\n'))
        c.close()
      },
    })
    const reply = readInkStream(new Response(feed), false, sent)
    const result = expect(reply).rejects.toThrow(SyntaxError)
    await started.promise
    gate.resolve()
    await result
    expect(sent).toHaveBeenCalledOnce()
  })

  it('returns a metered terminal answer without waiting for transport cleanup', async () => {
    const closing = Promise.withResolvers<void>()
    const cancel = vi.fn(() => closing.promise)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(frame({ id: 'final', choices: [
          { delta: { content: '正文' }, finish_reason: 'stop' },
        ], usage }) + 'data: [DONE]\n\n'))
      },
      cancel,
    })
    const delivered = vi.fn()
    const reply = readInkStream(new Response(body), false).then(data => delivered(modelReply(data, false)))
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(cancel).toHaveBeenCalledOnce()
      expect(delivered).toHaveBeenCalledWith(expect.objectContaining({
        receipt: 'final', answer: '正文', usage: expect.objectContaining({ input: 11, output: 7 }),
      }))
    } finally {
      closing.resolve()
      await reply
    }
  })

  it('assembles native tool fragments only after the terminal usage frame and rejects missing terminal usage', async () => {
    const parts = frame({ id: 'model-id', choices: [{ delta: { tool_calls: [
      { index: 0, id: 'c1', type: 'function', function: { name: 'assistant_message_send', arguments: '{"text":"' } }
    ] } }] }) + frame({ id: 'model-id', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '你好"}' } }] }, finish_reason: 'tool_calls' }] })
    const read = vi.fn(async () => {})
    await expect(readInkStream(response(parts), false, read)).rejects.toThrow('Incomplete assistant stream')
    expect(read).toHaveBeenCalledOnce()
    const result = modelReply(await readInkStream(response(parts + frame({ id: 'model-id', choices: [], usage }) + 'data: [DONE]\n\n'), false), false)
    expect(result).toMatchObject({ calls: [{ id: 'c1', type: 'function', function: { name: 'assistant_message_send', arguments: '{"text":"你好"}' } }],
      receipt: 'model-id', usage: { input: 11, output: 7 } })
  })

  it('reuses the native Responses adapter and full terminal response for final accounting', async () => {
    const id = 'resp_1', item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: '你好' }] }
    const native = frame({ type: 'response.created', response: { id, status: 'in_progress' } }) +
      frame({ type: 'response.in_progress', response: { id, status: 'in_progress' } }) +
      frame({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: '你好' }) +
      frame({ type: 'response.completed', response: { id, status: 'completed', output: [item], usage: { input_tokens: 11, output_tokens: 7 } } })
    const read = vi.fn(async () => {})
    expect(modelReply(await readInkStream(response(native), true, read), true)).toMatchObject({
      receipt: id, answer: '你好', usage: { input: 11, output: 7 },
    })
    expect(read).toHaveBeenCalledOnce()
  })

  it('settles valid native terminal usage but never executes a call inconsistent with its own stream fragments', async () => {
    const id = 'resp_1', item = { id: 'fc_1', type: 'function_call', call_id: 'c1', name: 'assistant_message_send' }
    const text = frame({ type: 'response.created', response: { id, status: 'in_progress' } }) +
      frame({ type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } }) +
      frame({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: '{"text":"甲"}' }) +
      frame({ type: 'response.completed', response: { id, status: 'completed', output: [{ ...item, arguments: '{"text":"乙"}' }],
        usage: { input_tokens: 11, output_tokens: 7 } } })
    const result = modelReply(await readInkStream(response(text), true), true)
    expect(result).toMatchObject({ receipt: id, answer: '', usage: { input: 11, output: 7 } })
    expect(result.calls).toBeUndefined()
  })
})
