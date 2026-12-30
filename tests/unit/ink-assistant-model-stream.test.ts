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
