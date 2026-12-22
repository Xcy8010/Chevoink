import { withAuthorUpdates } from './legacy-update-fixture.js'
import { describe, expect, it } from 'vitest'
import type { OpenAIToolDefinition } from '../../api/lib/ai-service'
import { effectView, hasAuthorUpdate, previewAuthorUpdate, takeAuthorUpdate } from '../../api/lib/agent/author-updates'

function definition(name: string, required?: string[]): OpenAIToolDefinition {
  return { type: 'function', function: { name, description: '', strict: false, parameters: {
    type: 'object', properties: { content: { type: 'string' } }, ...(required && { required }),
  } } }
}

describe('model-authored public writing updates', () => {
  it('keeps execution authority and removes the wire field before evaluating a write', () => {
    const tools = [definition('chapter_write', ['content']), definition('quality_analyze'), definition('ask_user')]
    const wire = withAuthorUpdates(tools)
    expect(wire.map(hasAuthorUpdate)).toEqual([true, true, false])
    expect(wire.map(effectView)).toEqual(tools)
    expect(wire[0].function.parameters.required).toEqual(['content'])
    expect(Object.keys(wire[0].function.parameters.properties as object)[0]).toBe('authorUpdate')
    const call = { name: 'chapter_write', id: 'a', arguments: JSON.stringify({ authorUpdate: '我从扣船写起。', content: '船呢？' }) }
    expect(takeAuthorUpdate(call)).toBe('我从扣船写起。')
    expect(JSON.parse(call.arguments)).toEqual({ content: '船呢？' })
  })

  it('does not repurpose strict or custom fields', () => {
    const strict = definition('chapter_read')
    strict.function.strict = true
    const custom = definition('chapter_write', ['authorUpdate'])
    custom.function.parameters.properties = { authorUpdate: { type: 'number' } }
    expect(withAuthorUpdates([strict, custom]).map(hasAuthorUpdate)).toEqual([false, false])
    expect(effectView(custom)).toBe(custom)
  })

  it('only previews a complete first string from the model', () => {
    const message = '我从“船”写起。'
    const raw = JSON.stringify({ authorUpdate: message, content: '未完成的正文' })
    expect(previewAuthorUpdate(raw.slice(0, raw.indexOf('content')))).toBe(message)
    expect(previewAuthorUpdate(raw.slice(0, raw.indexOf('起')))).toBeUndefined()
    expect(previewAuthorUpdate('{"other":' + raw + '}')).toBeUndefined()
    expect(previewAuthorUpdate('{"content":"authorUpdate"}')).toBeUndefined()
  })

  it.each(['{}', '{"authorUpdate":"."}', '{"authorUpdate":""}', '{"authorUpdate":null}', '{"content":"正文"}', '{"authorUpdate":"半截'])(
    'never invents a reply for %s', (args) => {
      const call = { id: 'a', name: 'chapter_write', arguments: args }
      expect(takeAuthorUpdate(call)).toBeFalsy()
      if (!args.endsWith('}')) expect(call.arguments).toBe(args)
    })

  it('leaves a truncated call unexecutable and untouched', () => {
    const call = { id: 'a', name: 'chapter_write', arguments: '{"authorUpdate":"未发完"}', incomplete: true }
    const original = { ...call }
    expect(takeAuthorUpdate(call)).toBeUndefined()
    expect(call).toEqual(original)
  })
})
