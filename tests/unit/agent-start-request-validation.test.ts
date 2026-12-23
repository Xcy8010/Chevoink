import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseAgentStartRequest } from '../../api/lib/agent/start-request-validation.js'
import { MAX_AGENT_RUN_PROMPT_CHARS } from '../../shared/contracts/agent-attachments.js'

const source = { sessionId: 'synthetic-session', novelId: 'synthetic-novel', mode: 'build', prompt: '继续创作',
  clientRequestId: 'e89d807a-5bac-4f4e-920a-098e6dfc852a', modelTier: 'speed', reasoningEffort: 'high' }
const attachments = Array.from({length: 3}, (_, i) => ({id:`file-${i}`, kind:'file', name:`synthetic-${i}.docx`,
  url:`/api/uploads/agent-attachments/synthetic-owner/synthetic-${i}.docx`, size: 100 }))
afterEach(() => vi.restoreAllMocks())

describe('agent start admission validation', () => {
  it('preserves selected model, explicit resume, three uploaded files, and the original delivery identity', () => {
    const input = {...source, resumeRunId:'synthetic-run', attachments, selection:{ text:'选中的文字', start:0, end:5 }, modelSelectionExplicit:true }
    expect(parseAgentStartRequest(input, 'synthetic-request')).toEqual(input)
  })
  it('accepts exactly the original server limit after semantically identical whitespace normalization', () => {
    const text = '字'.repeat(MAX_AGENT_RUN_PROMPT_CHARS)
    const input = {...source, prompt:'  '+text+'  '}
    expect(parseAgentStartRequest(input, 'synthetic-request')).toEqual({...input,prompt:text})
    expect(input.prompt).toBe('  '+text+'  ')
  })
  it.each([
    [{...source,prompt:'字'.repeat(MAX_AGENT_RUN_PROMPT_CHARS+1)},'拆成几条消息发送','prompt'],
    [{...source,attachments:[...attachments,attachments[0]]},'最多可附','attachments'],
    [{...source,attachments:[{ ...attachments[0],url:'https://example.test/PRIVATE_URL' }]},'第 1 个附件的信息无法识别','attachments'],
    [{...source,attachments:'PRIVATE_LIST'},'附件列表无法识别','attachments'],
    [{...source,modelTier:'PRIVATE_MODEL'},'重新选择','modelTier'],
    [{...source,selection:{text:'PRIVATE_TEXT', start:'PRIVATE_POSITION'}},'重新选取','selection'],
    [{...source,clientRequestId:'PRIVATE_REQUEST'},'刷新创作区','clientRequestId'],
  ])('rejects an invalid proposal before admission with field-only diagnostics', (input, message, field) => {
    const warn = vi.spyOn(console,'warn').mockImplementation(()=>{})
    const original = JSON.stringify(input)
    expect(()=>parseAgentStartRequest(input, 'synthetic-request')).toThrow(expect.objectContaining({code:'VALIDATION_ERROR',message:expect.stringContaining(message)}))
    const diagnostic = warn.mock.calls[0][1] as string
    expect(JSON.parse(diagnostic).fields.every((item: {path:unknown;code:unknown}) => typeof item.path === 'string' && typeof item.code === 'string')).toBe(true)
    expect(diagnostic).toContain(field)
    expect(diagnostic).not.toMatch(/PRIVATE_|synthetic-owner|synthetic-novel|继续创作/)
    expect(JSON.stringify(input)).toBe(original)
  })
})
