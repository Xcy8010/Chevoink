import { it, expect } from 'vitest'
import { inputUsageProfile } from '../../api/lib/agent/input-usage.js'

it('compares only the same series, never exports request data or treats missing cache as zero', () => {
  const tools = [{ name: 'private tool data' }]
  const messages = [{ role: 'system', content: 'secret' }, { role: 'tool', content: '原文' }]
  const profile = (key: string) => inputUsageProfile({ tools, messages }, 120, 320481, 279212, 258000, key)
  expect(profile('run1')).toMatchObject({ anomaly: 'cache_above_window', commonBlockBytes: null })
  messages.push({ role: 'assistant', content: '正文' })
  const next = profile('run1')
  expect(next.firstChangedBlock).toBe('assistant')
  expect(next.commonBlockBytes).toBeGreaterThan(0)
  expect(next.toolResultBytes).toBe(Buffer.byteLength(JSON.stringify(messages[1])))
  expect(JSON.stringify(next)).not.toMatch(/secret|原文|正文|private tool data/)
  expect(profile('run2').commonBlockBytes).toBeNull()
  expect(inputUsageProfile({}, 72000, 299000, null, 258000)).toMatchObject({ anomaly: 'input_above_window', reportedCached: null })
  expect(inputUsageProfile({}, 200, null, null).anomaly).toBeNull()
})
it('separates external vision references from plain text', () => {
  expect(inputUsageProfile({ input: [{ content: [{ type: 'input_image' }] }] }, 620, 1100, null).anomaly).toBeNull()
  expect(inputUsageProfile({ messages: [{ content: [{ type: 'image_url' }] }] }, 620, 1100, 0).anomaly).toBeNull()
  expect(inputUsageProfile({ messages: [] }, 620, 1100, 0).anomaly).toBe('text_input_above_bytes')
})
