import { describe, expect, it } from 'vitest'
import { modelReply, providerRejection, type ToolCall } from '../../api/lib/ink-assistant/model.js'
import { command, fixture, receipt, target } from './ink-assistant.fixture.js'

function search(id: string, area: string, inputs = {}): ToolCall {
  return { id, type: 'function', function: { name: 'ink_find', arguments: JSON.stringify({ area, ...inputs }) } }
}
const ask = () => command({ kind: 'chat', text: '我在写的故事是不是有一个跟信件有关的？' })
const find = search('look', 'books', { keyword: '信' })

describe('model-directed private studio reads', () => {
  it('recognizes both provider formats and preserves metering even when a call is invalid', () => {
    const base = { id: 'receipt', usage: { input_tokens: 8, output_tokens: 12 } }
    const chat = (calls: unknown[]) => modelReply({ ...base, choices: [{
      finish_reason: 'tool_calls', message: { content: '不展示中间步骤', tool_calls: calls },
    }] }, false)
    expect(chat([find])).toMatchObject({ calls: [find], answer: '' })
    const output = [{ type: 'function_call', call_id: find.id, ...find.function }]
    expect(modelReply({ ...base, status: 'completed', output }, true)).toMatchObject({ calls: [find], answer: '' })
    expect(modelReply({ ...base, status: 'incomplete', output }, true).calls).toBeUndefined()
    for (const bad of [[find, find], [{ ...find, id: '' }], [{ ...find, function: { name: 'broken name' } }]]) {
      expect(chat(bad)).toMatchObject({ usage: { input: 8, output: 12 }, answer: '' })
      expect(chat(bad).calls).toBeUndefined()
    }
  })
  it('lets the model locate an unmentioned book, inspect its sessions, and answer in a single visible turn', async () => {
    const f = fixture()
    await f.adopt()
    const request = ask()
    const before = await f.view()
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: [target.novelTitle] },
      novelId: 'book', dependencies: [{ book: true, novelId: 'book' }] })
    const final = receipt('是《雾港来信》，你还开过「灯塔下的信」。')
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [find, { ...find, id: 'again' }] })
      .mockResolvedValueOnce({ ...receipt(''), calls: [search('read', 'sessions', { book: target.novelTitle })] })
      .mockResolvedValueOnce(final)
    const reply = await f.service.execute('a', request)
    expect(reply.text).toBe(final.answer)
    expect(f.studio.library).toHaveBeenCalledTimes(2)
    expect(f.studio.library).toHaveBeenNthCalledWith(1, 'a', { page: 1, books: true, keyword: '信' })
    expect(f.studio.library).toHaveBeenNthCalledWith(2, 'a', { page: 1, tasks: true, titles: [target.novelTitle] })
    const last = f.model.prepare.mock.calls[2][0]
    expect(last.tools?.map(t => t.function.name)).toContain('ink_find')
    const results = last.messages.filter(m => m.role === 'tool')
    expect(results.map(m => m.tool_call_id)).toEqual(['look', 'again', 'read'])
    expect(results[2].content).toContain(target.title)
    const after = await f.boot().view('a')
    expect(after.turns).toHaveLength(before.turns.length + 1)
    expect(JSON.stringify(after)).not.toMatch(/ink_find|tool_calls|again/u)
    const charges = f.store.read().charges
    expect(charges).toHaveLength(3)
    expect(new Set(charges.map(c => c.request)).size).toBe(3)
    expect(charges[0].request).toBe(request.id)
    expect((await f.service.execute('a', request)).text).toBe(final.answer)
    expect(f.post).toHaveBeenCalledTimes(3)
    f.state.allowed = false
    expect(JSON.stringify(await f.view())).not.toContain(target.novelTitle)
  })
  it('refuses arbitrary owner selection or commands and only sends a search hint back to the model', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
      search('cross', 'books', { owner: 'b' }), { ...find, id: 'bad', function: { name: 'erase', arguments: '{}' } },
      { ...find, id: 'json', function: { ...find.function, arguments: '{' } },
    ] })
    await f.service.execute('a', ask())
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.model.prepare.mock.calls[1][0].messages.filter(m => m.role === 'tool').every(m => JSON.parse(m.content).status === 'failed')).toBe(true)
  })
  it('releases a conclusive unsupported-tools refusal without a silent tool-less retry', async () => {
    const f = fixture()
    await f.adopt()
    const body = { error: { message: 'This provider does not support tools' } }
    expect(providerRejection(500, false, body)).toBeNull()
    expect(providerRejection(400, false, { ...body, usage: {} })).toBeNull()
    f.post.mockRejectedValueOnce(providerRejection(422, false, body))
    const request = ask()
    expect(await f.service.execute('a', request)).toMatchObject({ delivery: 'not-sent', failure: 'refused' })
    expect(f.model.prepare.mock.calls[0][0].tools?.length).toBeGreaterThan(0)
    expect(f.model.prepare).toHaveBeenCalledOnce()
    expect(f.store.read().charges).toHaveLength(0)
    expect(f.store.read().account.budget.hold).toBeUndefined()
  })
  it('keeps the first receipt when the next inference is uncertain and never dispatches it twice', async () => {
    const f = fixture()
    await f.adopt()
    const request = ask()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [find] }).mockRejectedValueOnce(Error('timeout'))
    await f.service.execute('a', request)
    const { charges, account } = f.store.read()
    expect(charges).toMatchObject([{ request: request.id }])
    expect(account.budget.hold).toMatchObject({ turnId: request.id, phase: 'unresolved' })
    expect(account.budget.hold?.request).not.toBe(request.id)
    await f.boot().status('a', request.id)
    await f.service.execute('a', request)
    expect(f.post).toHaveBeenCalledTimes(2)
  })
})
