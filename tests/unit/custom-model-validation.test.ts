import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), fetchModels: vi.fn(), destroy: vi.fn(async () => undefined), agent: vi.fn() }))
vi.mock('undici', () => ({ fetch: (url: URL, init: { method?: string }) => init.method === 'GET' ? mocks.fetchModels(url, init) : mocks.fetch(url, init), Agent: class { constructor(options: unknown) { mocks.agent(options) } destroy = mocks.destroy } }))
vi.mock('../../api/lib/prisma.js', () => ({ DataAccessError: class extends Error {
  constructor(public status: number, public code: string, message: string) { super(message) }
} }))
import { validateCustomModelCapabilities } from '../../api/lib/custom-model-validation.js'
import { publicEgressLookup } from '../../api/lib/public-http.js'

const input = { provider: 'compatible', modelName: 'arbitrary-model', baseUrl: 'https://models.example.com/v1', apiKey: 'secret-for-tests-only' }
const knownResponses = { ...input, modelName: 'gpt-6-astra', baseUrl: 'https://api.openai.com/v1' }
const response = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
const requiresNativeTools = (status = 400) => response({ error: {
  message: 'Function calling with reasoning is not supported in Chat Completions; use the Responses API.',
} }, status)
type Body = { reasoning_effort?: string; messages: Array<{ content: string | Array<{ type: string; image_url?: { url: string } }> }>; tools?: unknown[] }
const bodyOf = (init: { body: string }) => JSON.parse(init.body) as Body
const textResult = (body: Body) => response({ choices: [{ message: { content: String(body.messages[0].content).split(': ').at(-1) }, finish_reason: 'stop' }] })
const unsupported = (field = 'reasoning_effort') => response({ error: { message: `Unsupported parameter: ${field}`, param: field } }, 400)
async function successfulProbe(_url: URL, init: { body: string }) {
  const body = bodyOf(init)
  if (body.tools) {
    const token = String(body.messages[0].content).match(/token (\w+)/)?.[1]
    return response({ choices: [{ message: { tool_calls: [{ type: 'function', function: { name: 'capability_probe', arguments: JSON.stringify({ token }) } }] } }] })
  }
  if (Array.isArray(body.messages[0].content)) {
    const url = body.messages[0].content.find(part => part.type === 'image_url')?.image_url?.url ?? ''
    const pixels = await sharp(Buffer.from(url.split(',')[1], 'base64')).removeAlpha().raw().toBuffer()
    const colors: Record<string, string> = { '255,0,0': 'red', '0,160,0': 'green', '0,0,255': 'blue', '255,255,0': 'yellow', '0,0,0': 'black', '255,255,255': 'white', '255,136,0': 'orange', '128,0,128': 'purple' }
    const answer = [0, 32, 64, 96].map(x => colors[[...pixels.subarray(x * 3, x * 3 + 3)].join(',')]).join(',')
    return response({ choices: [{ message: { content: answer } }] })
  }
  return textResult(body)
}
async function successfulResponsesProbe(url: URL, init: { body: string }) {
  const body = JSON.parse(init.body)
  const content = body.input[0].content
  const chatContent = Array.isArray(content) ? content.map(part => part.type === 'input_image'
    ? { type: 'image_url', image_url: { url: part.image_url } } : { type: 'text', text: part.text }) : content
  const chat = await successfulProbe(url, { body: JSON.stringify({ messages: [{ content: chatContent }], tools: body.tools }) })
  const { choices: [{ message }] } = await chat.json()
  const output = message.tool_calls
    ? message.tool_calls.map(call => ({ type: 'function_call', call_id: 'call_probe', status: 'completed', ...call.function }))
    : [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: message.content }] }]
  return response({ status: 'completed', output })
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.fetch.mockImplementation(successfulProbe)
  mocks.fetchModels.mockImplementation(() => response({}, 404))
})
afterEach(() => vi.useRealTimers())

describe('custom account capability validation', () => {
  it('discovers the actual lowest effort from same-line model metadata, without borrowing a sibling model', async () => {
    mocks.fetchModels.mockImplementation(() => response({ data: [
      { id: 'other-model', effort: { supported_levels: ['none', 'low'] } },
      { id: input.modelName, effort: { supported_levels: ['max', 'high'] } },
    ] }))
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({ reviewReasoning: { kind: 'effort', effort: 'high' } })
    expect(mocks.fetchModels.mock.lastCall?.[0].href).toBe(input.baseUrl + '/models')
    expect(mocks.fetchModels.mock.lastCall?.[1]).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Authorization: 'Bearer ' + input.apiKey } })
    expect(mocks.fetch).toHaveBeenCalledTimes(6)
    expect(mocks.fetchModels).toHaveBeenCalledOnce()
  })

  it('prefers a declared thinking switch to every reasoning level', async () => {
    mocks.fetchModels.mockImplementation(() => response({ data: [{ id: input.modelName,
      thinking: { supported_modes: ['enabled', 'disabled'] }, effort: { supported_levels: ['minimal', 'high'] },
    }] }))
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({ reviewReasoning: { kind: 'off', parameter: 'thinking' } })
  })

  it('keeps generation capabilities when optional discovery is redirected and leaves reasoning unconfirmed', async () => {
    mocks.fetchModels.mockResolvedValue(new Response('', { status: 307, headers: { location: 'https://unrelated.example/v1/models' } }))
    const validated = await validateCustomModelCapabilities(input)
    expect(validated).toMatchObject({ capabilityValidation: { text: 'verified', vision: 'verified', tools: 'verified', requests: 6 } })
    expect(validated).not.toHaveProperty('reviewReasoning')
    expect(mocks.fetchModels).toHaveBeenCalledOnce()
  })

  it('only accepts an explicitly effective effort from a successful synthetic response', async () => {
    mocks.fetchModels.mockImplementation(() => response({ data: [{ id: input.modelName, supported_parameters: ['reasoning_effort'] }] }))
    mocks.fetch.mockImplementation(async (url, init) => {
      const result = await successfulProbe(url, init)
      const body = bodyOf(init)
      if (body.tools || Array.isArray(body.messages[0].content)) return result
      return response({ ...await result.json(), effective_reasoning_effort: body.reasoning_effort === 'low' ? 'max' : body.reasoning_effort })
    })
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({ reviewReasoning: { kind: 'effort', effort: 'medium' } })
  })

  it.each([
    knownResponses,
    { ...input, modelName: 'gpt-6.1-terra', baseUrl: 'https://yunshu.chevolink.com/v1/' },
  ])('verifies actual native text, vision and tools for $modelName without probing Chat', async selected => {
    mocks.fetch.mockImplementation(successfulResponsesProbe)
    expect(await validateCustomModelCapabilities({ ...input, ...selected })).toMatchObject({
      reasoningEfforts: ['low', 'medium', 'high', 'max'], defaultReasoningEffort: 'high',
      reasoningParameterMode: 'native', outputTokenParameter: null, visionEnabled: true, toolCallingProtocol: 'responses',
      capabilityValidation: { protocol: 'responses', text: 'verified', reasoning: 'parameter_accepted', vision: 'verified', tools: 'verified', requests: 6 },
    })
    const requests = mocks.fetch.mock.calls.map(([url, init]) => ({ url, init, body: JSON.parse(init.body) }))
    expect(requests.slice(0, 4).map(({ body }) => body.reasoning.effort)).toEqual(['high', 'medium', 'low', 'max'])
    expect(requests.every(({ url, init, body }) => url.href === selected.baseUrl.replace(/\/$/, '') + '/responses'
      && init.redirect === 'manual' && body.max_output_tokens === 256 && body.stream === false && body.store === false
      && !('messages' in body) && !('reasoning_effort' in body) && !('max_tokens' in body) && !('include' in body))).toBe(true)
    expect(requests[4].body.input[0].content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'input_image', image_url: expect.stringMatching(/^data:image\/png;base64,/) }),
    ]))
    expect(requests[5].body.tools).toEqual([expect.objectContaining({ type: 'function', name: 'capability_probe' })])
    expect(requests[5].body.tools[0]).not.toHaveProperty('function')
  })

  it('keeps the seven-request bound when Responses explicitly rejects reasoning.effort', async () => {
    mocks.fetch.mockImplementation((url, init) => JSON.parse(init.body).reasoning ? unsupported('reasoning.effort') : successfulResponsesProbe(url, init))
    expect(await validateCustomModelCapabilities(knownResponses)).toMatchObject({
      reasoningParameterMode: 'omit', reasoningEfforts: ['none'], toolCallingProtocol: 'responses',
      capabilityValidation: { protocol: 'responses', requests: 7 },
    })
    expect(mocks.fetch.mock.calls.slice(4).every(([, init]) => !('reasoning' in JSON.parse(init.body)))).toBe(true)
  })

  it.each([400, 422])('learns native tools from an explicit Chat %i and one verified native probe', async status => {
    mocks.fetch.mockImplementation((url, init) => url.pathname.endsWith('/responses') ? successfulResponsesProbe(url, init)
      : bodyOf(init).tools ? requiresNativeTools(status) : successfulProbe(url, init))
    await expect(validateCustomModelCapabilities({ ...input, baseUrl: 'https://models.example.com/gateway/v1/' })).resolves.toMatchObject({
      outputTokenParameter: 'max_tokens', toolCallingProtocol: 'responses',
      capabilityValidation: { protocol: 'responses', vision: 'verified', tools: 'verified', requests: 7 },
    })
    const calls = mocks.fetch.mock.calls
    expect(calls.slice(0, 6).map(([url]) => url.pathname)).toEqual(Array(6).fill('/gateway/v1/chat/completions'))
    expect(calls[6][0].href).toBe('https://models.example.com/gateway/v1/responses')
    expect(calls[6][1]).toMatchObject({ redirect: 'manual', headers: { Authorization: 'Bearer ' + input.apiKey } })
    expect(JSON.parse(calls[6][1].body)).toMatchObject({ reasoning: { effort: 'low' }, max_output_tokens: 256,
      stream: false, store: false, tools: [{ type: 'function', name: 'capability_probe' }] })
  })

  it.each([400, 429, 503])('does not select Responses after unrelated or unavailable HTTP %i', async status => {
    mocks.fetch.mockImplementation((url, init) => bodyOf(init).tools
      ? status === 400 ? response({ error: { message: 'invalid request' } }, status) : requiresNativeTools(status)
      : successfulProbe(url, init))
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({
      toolCallingProtocol: null, capabilityValidation: { tools: 'unconfirmed', requests: 6 },
    })
    expect(mocks.fetch.mock.calls.every(([url]) => url.pathname === '/v1/chat/completions')).toBe(true)
  })

  it('does not retry a quota envelope returned as HTTP 400 with compatibility wording', async () => {
    mocks.fetch.mockImplementation((url, init) => bodyOf(init).tools ? response({ error: {
      code: 'insufficient_quota', message: 'Function calling requires the Responses API.',
    } }, 400) : successfulProbe(url, init))
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({
      toolCallingProtocol: null, capabilityValidation: { tools: 'unconfirmed', requests: 6 },
    })
    expect(mocks.fetch.mock.calls.every(([url]) => url.pathname === '/v1/chat/completions')).toBe(true)
  })

  it('does not repeat an explicit tool-protocol rejection that carries usage evidence', async () => {
    mocks.fetch.mockImplementation((url, init) => bodyOf(init).tools ? response({
      error: { message: 'Function calling requires the Responses API.' }, usage: { prompt_tokens: 14 },
    }, 400) : successfulProbe(url, init))
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({
      toolCallingProtocol: null, capabilityValidation: { tools: 'unconfirmed', requests: 6 },
    })
    expect(mocks.fetch.mock.calls.every(([url]) => url.pathname === '/v1/chat/completions')).toBe(true)
  })

  it('does not follow a redirect or retain native proof from the optional same-origin attempt', async () => {
    mocks.fetch.mockImplementation((url, init) => url.pathname.endsWith('/responses')
      ? new Response('', { status: 307, headers: { location: 'https://replacement.example/v1/responses' } })
      : bodyOf(init).tools ? requiresNativeTools() : successfulProbe(url, init))
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({
      toolCallingProtocol: null, capabilityValidation: { tools: 'unconfirmed', requests: 7 },
    })
    expect(mocks.fetch.mock.lastCall?.[0].href).toBe('https://models.example.com/v1/responses')
    expect(mocks.fetch.mock.lastCall?.[1].redirect).toBe('manual')
  })

  it('does not exceed the existing cap to learn native tools after output negotiation', async () => {
    mocks.fetch.mockImplementation((url, init) => {
      const body = JSON.parse(init.body)
      if ('max_tokens' in body) return response({ error: { message: 'Unsupported max_tokens; use max_completion_tokens' } }, 400)
      return body.tools ? requiresNativeTools() : successfulProbe(url, init)
    })
    await expect(validateCustomModelCapabilities(input)).resolves.toMatchObject({
      outputTokenParameter: 'max_completion_tokens', toolCallingProtocol: null,
      capabilityValidation: { vision: 'verified', tools: 'unconfirmed', requests: 7 },
    })
    expect(mocks.fetch.mock.calls.every(([url]) => url.pathname === '/v1/chat/completions')).toBe(true)
  })

  it('does not accept a Chat-shaped success envelope as verified native Responses', async () => {
    mocks.fetch.mockResolvedValue(response({ choices: [{ message: { content: 'canned' }, finish_reason: 'stop' }] }))
    await expect(validateCustomModelCapabilities(knownResponses))
      .rejects.toMatchObject({ code: 'CUSTOM_MODEL_INVALID_RESPONSE' })
    expect(mocks.fetch).toHaveBeenCalledOnce()
  })

  it('does not certify a native tool reply with an extra incomplete function call', async () => {
    mocks.fetch.mockImplementation(async (url, init) => {
      const result = await successfulResponsesProbe(url, init)
      if (!JSON.parse(init.body).tools) return result
      const payload = await result.json()
      return response({ ...payload, output: [...payload.output, { type: 'function_call', status: 'incomplete' }] })
    })
    const result = await validateCustomModelCapabilities(knownResponses)
    expect(result).toMatchObject({ toolCallingProtocol: null, capabilityValidation: { vision: 'verified', tools: 'unconfirmed', requests: 6 } })
    expect(result.capabilityValidation).not.toHaveProperty('protocol')
  })

  it('tests all four native efforts and verifies actual image and native tool responses', async () => {
    const result = await validateCustomModelCapabilities(input)
    expect(result).toMatchObject({ reasoningEfforts: ['low', 'medium', 'high', 'max'], defaultReasoningEffort: 'high',
      reasoningParameterMode: 'native', outputTokenParameter: 'max_tokens', visionEnabled: true,
      capabilityValidation: { text: 'verified', reasoning: 'parameter_accepted', vision: 'verified', tools: 'verified', requests: 6 } })
    expect(mocks.fetch.mock.calls.slice(0, 4).map(([, init]) => bodyOf(init).reasoning_effort)).toEqual(['high', 'medium', 'low', 'max'])
    expect(mocks.fetch.mock.calls.every(([url, init]) => url.href === 'https://models.example.com/v1/chat/completions'
      && init.method === 'POST' && init.redirect === 'manual' && JSON.parse(init.body).max_tokens === 256)).toBe(true)
    expect(mocks.agent).toHaveBeenCalledWith(expect.objectContaining({ connect: { lookup: publicEgressLookup, timeout: 8000 } }))
    expect(mocks.destroy).toHaveBeenCalledOnce()
  })

  it('keeps only accepted strengths rather than guessing from provider/model names', async () => {
    mocks.fetch.mockImplementation((url, init) => ['medium', 'max'].includes(bodyOf(init).reasoning_effort ?? '') ? unsupported() : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities({ ...input, provider: 'unknown', modelName: 'deepseek-sounding-but-different' }))
      .toMatchObject({ reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', reasoningParameterMode: 'native' })
  })

  it('tries omission only after explicit rejection, bounded to seven requests', async () => {
    mocks.fetch.mockImplementation((url, init) => bodyOf(init).reasoning_effort ? unsupported() : successfulProbe(url, init))
    const result = await validateCustomModelCapabilities(input)
    expect(result).toMatchObject({ reasoningEfforts: ['none'], defaultReasoningEffort: 'none', reasoningParameterMode: 'omit', capabilityValidation: { requests: 7 } })
    expect(mocks.fetch.mock.calls.slice(4).every(([, init]) => !('reasoning_effort' in JSON.parse(init.body)))).toBe(true)
  })

  it.each([[401, 'CUSTOM_MODEL_AUTH_FAILED'], [403, 'CUSTOM_MODEL_AUTH_FAILED'], [429, 'CUSTOM_MODEL_RATE_LIMITED'], [500, 'CUSTOM_MODEL_PROVIDER_UNAVAILABLE'], [503, 'CUSTOM_MODEL_PROVIDER_UNAVAILABLE']])('does not classify HTTP %s as unsupported or leak provider errors', async (status, code) => {
      mocks.fetch.mockResolvedValue(response({ error: { message: `${input.apiKey} unsupported reasoning_effort` } }, Number(status)))
      await expect(validateCustomModelCapabilities(input)).rejects.toMatchObject({ code })
      expect(mocks.fetch).toHaveBeenCalledOnce()
      expect(mocks.destroy).toHaveBeenCalledOnce()
    })

  it.each([response({ error: { message: 'invalid model' } }, 400), response({ choices: [{ message: { content: 'OK' } }] }), response({ error: { message: 'reasoning_effort unsupported' } })])('does not treat generic 400, canned 200 or embedded error as capability evidence', async rejected => {
      mocks.fetch.mockResolvedValue(rejected)
      await expect(validateCustomModelCapabilities(input)).rejects.toMatchObject({ code: 'CUSTOM_MODEL_INVALID_RESPONSE' })
      expect(mocks.fetch).toHaveBeenCalledOnce()
    })

  it('does not enable vision on a 200 response without the correct image answer', async () => {
    mocks.fetch.mockImplementation((url, init) => Array.isArray(bodyOf(init).messages[0].content)
      ? response({ choices: [{ message: { content: 'I can see images.' } }] }) : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities(input)).toMatchObject({ visionEnabled: false, capabilityValidation: { vision: 'unconfirmed', tools: 'verified' } })
  })

  it('keeps a usable text model when vision is explicitly unsupported', async () => {
    mocks.fetch.mockImplementation((url, init) => Array.isArray(bodyOf(init).messages[0].content) ? unsupported('image_url') : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities(input)).toMatchObject({ visionEnabled: false, capabilityValidation: { vision: 'unsupported' } })
  })

  it('keeps optional provider failures unconfirmed rather than unsupported', async () => {
    mocks.fetch.mockImplementation((url, init) => bodyOf(init).tools || Array.isArray(bodyOf(init).messages[0].content)
      ? response({ error: { message: 'unavailable' } }, 503) : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities(input)).toMatchObject({ visionEnabled: false, capabilityValidation: { vision: 'unconfirmed', tools: 'unconfirmed' } })
  })

  it('rejects redirects without forwarding the key or following the location', async () => {
    mocks.fetch.mockResolvedValue(new Response('', { status: 307, headers: { location: 'https://other.example.com' } }))
    await expect(validateCustomModelCapabilities(input)).rejects.toMatchObject({ code: 'CUSTOM_MODEL_REDIRECT_REJECTED' })
    expect(mocks.fetch).toHaveBeenCalledOnce()
  })

  it.each(['http://127.0.0.1/v1', 'http://localhost/v1', 'http://public.example.com/v1', 'https://user:password@example.com/v1', 'https://example.com/v1?key=x'])('rejects unsafe or ambiguous endpoint %s before dispatch', async baseUrl => {
      await expect(validateCustomModelCapabilities({ ...input, baseUrl })).rejects.toMatchObject({ code: 'CUSTOM_MODEL_URL_INVALID' })
      expect(mocks.fetch).not.toHaveBeenCalled()
    })

  it('bounds error response bodies', async () => {
    mocks.fetch.mockResolvedValue(new Response('x'.repeat(65537), { status: 400 }))
    await expect(validateCustomModelCapabilities(input)).rejects.toMatchObject({ code: 'CUSTOM_MODEL_CONNECTION_FAILED' })
    expect(mocks.fetch).toHaveBeenCalledOnce()
  })

  it('stops on cancellation without attempting fallback', async () => {
    const controller = new AbortController(); controller.abort()
    await expect(validateCustomModelCapabilities({ ...input, signal: controller.signal })).rejects.toMatchObject({ code: 'CUSTOM_MODEL_VALIDATION_CANCELLED' })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('bounds each attempt to twelve seconds without labeling timeout unsupported', async () => {
    vi.useFakeTimers()
    mocks.fetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))))
    const assertion = expect(validateCustomModelCapabilities(input)).rejects.toMatchObject({ code: 'CUSTOM_MODEL_VALIDATION_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(12_001)
    await assertion
    expect(mocks.fetch).toHaveBeenCalledOnce()
  })

  it('accepts opaque high/max thinking truncated by the small probe, with text verified by low', async () => {
    mocks.fetch.mockImplementation((url, init) => ['high', 'max'].includes(bodyOf(init).reasoning_effort ?? '')
      ? response({ choices: [{ message: { content: null }, finish_reason: 'length' }], usage: { prompt_tokens: 40, completion_tokens: 256 } })
      : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities(input)).toMatchObject({ reasoningEfforts: ['low', 'medium', 'high', 'max'],
      defaultReasoningEffort: 'high', capabilityValidation: { text: 'verified', reasoning: 'parameter_accepted' } })
  })

  it('uses a no-parameter nonce probe to verify text without mislabeling accepted reasoning unsupported', async () => {
    mocks.fetch.mockImplementation((url, init) => bodyOf(init).reasoning_effort
      ? response({ choices: [{ message: { content: null }, finish_reason: 'length' }], usage: { prompt_tokens: 40, completion_tokens: 256 } })
      : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities(input)).toMatchObject({ reasoningEfforts: ['low', 'medium', 'high', 'max'],
      reasoningParameterMode: 'native', capabilityValidation: { text: 'verified', reasoning: 'parameter_accepted', requests: 7 } })
  })

  it('does not label truncated private reasoning as verified text without a real nonce reply', async () => {
    // A fresh body is needed for each bounded read.
    mocks.fetch.mockImplementation(async () => response({ choices: [{ message: { content: null }, finish_reason: 'length' }], usage: { prompt_tokens: 40, completion_tokens: 256 } }))
    await expect(validateCustomModelCapabilities(input)).rejects.toMatchObject({ code: 'CUSTOM_MODEL_INVALID_RESPONSE' })
    expect(mocks.fetch).toHaveBeenCalledTimes(5)
  })

  it('negotiates max_completion_tokens only from an explicit replacement error and uses it thereafter', async () => {
    mocks.fetch.mockImplementation((url, init) => 'max_tokens' in JSON.parse(init.body)
      ? response({ error: { param: 'max_tokens', message: 'Unsupported parameter: max_tokens. Use max_completion_tokens instead.' } }, 400)
      : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities(input)).toMatchObject({ outputTokenParameter: 'max_completion_tokens', capabilityValidation: { requests: 7 } })
    expect(mocks.fetch.mock.calls.slice(1).every(([, init]) => JSON.parse(init.body).max_completion_tokens === 256 && !('max_tokens' in JSON.parse(init.body)))).toBe(true)
    expect(mocks.fetch.mock.calls.every(([, init]) => !('temperature' in JSON.parse(init.body)))).toBe(true)
  })

  it('keeps the seven-request limit when both output-parameter negotiation and reasoning omission are needed', async () => {
    mocks.fetch.mockImplementation((url, init) => 'max_tokens' in JSON.parse(init.body)
      ? response({ error: { param: 'max_tokens', message: 'max_tokens is unsupported; use max_completion_tokens.' } }, 422)
      : bodyOf(init).reasoning_effort ? unsupported() : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities(input)).toMatchObject({ outputTokenParameter: 'max_completion_tokens',
      reasoningParameterMode: 'omit', capabilityValidation: { requests: 7, vision: 'verified', tools: 'unconfirmed' } })
    expect(mocks.fetch).toHaveBeenCalledTimes(7)
  })

  it('does not retry a generic output rejection or an ambiguous replacement suggestion', async () => {
    mocks.fetch.mockImplementation(async () => response({ error: { message: 'Request invalid; try max_completion_tokens.' } }, 400))
    await expect(validateCustomModelCapabilities(input)).rejects.toMatchObject({ code: 'CUSTOM_MODEL_INVALID_RESPONSE' })
    expect(mocks.fetch).toHaveBeenCalledOnce()
  })

  it('preserves the explicitly selected DeepSeek thinking protocol in every probe', async () => {
    expect(await validateCustomModelCapabilities({ ...input, provider: 'deepseek' })).toMatchObject({ thinkingEnabled: true, reasoningParameterMode: 'native' })
    expect(mocks.fetch.mock.calls.every(([, init]) => JSON.parse(init.body).thinking?.type === 'enabled')).toBe(true)
  })

  it('does not infer the thinking switch from a model name or URL', async () => {
    expect(await validateCustomModelCapabilities({ ...input, modelName: 'deepseek-chat', baseUrl: 'https://api.deepseek.com' })).toMatchObject({ thinkingEnabled: false })
    expect(mocks.fetch.mock.calls.every(([, init]) => !('thinking' in JSON.parse(init.body)))).toBe(true)
  })

  it('omits an explicitly rejected thinking field in one bounded retry and all subsequent probes', async () => {
    mocks.fetch.mockImplementation((url, init) => 'thinking' in JSON.parse(init.body) ? unsupported('thinking') : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities({ ...input, provider: 'deepseek' })).toMatchObject({ thinkingEnabled: false, capabilityValidation: { requests: 7 } })
    expect(mocks.fetch.mock.calls.slice(1).every(([, init]) => !('thinking' in JSON.parse(init.body)))).toBe(true)
  })

  it('retains accepted thinking when only reasoning_effort is unsupported', async () => {
    mocks.fetch.mockImplementation((url, init) => bodyOf(init).reasoning_effort ? unsupported() : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities({ ...input, provider: 'deepseek' })).toMatchObject({ thinkingEnabled: true, reasoningParameterMode: 'omit', reasoningEfforts: ['none'] })
    expect(mocks.fetch.mock.calls.every(([, init]) => JSON.parse(init.body).thinking?.type === 'enabled')).toBe(true)
  })

  it.each([401, 429, 503])('never disables thinking after HTTP %s', async status => {
    mocks.fetch.mockImplementation(async () => response({ error: { message: 'thinking unsupported' } }, status))
    await expect(validateCustomModelCapabilities({ ...input, provider: 'deepseek' })).rejects.toBeInstanceOf(Error)
    expect(mocks.fetch).toHaveBeenCalledOnce()
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).thinking).toEqual({ type: 'enabled' })
  })

  it('shares seven requests across both protocol negotiations and skips optional probes when exhausted', async () => {
    mocks.fetch.mockImplementation((url, init) => 'thinking' in JSON.parse(init.body) ? unsupported('thinking')
      : 'max_tokens' in JSON.parse(init.body) ? response({ error: { message: 'max_tokens unsupported, use max_completion_tokens.' } }, 400)
        : successfulProbe(url, init))
    expect(await validateCustomModelCapabilities({ ...input, provider: 'deepseek' })).toMatchObject({ thinkingEnabled: false,
      outputTokenParameter: 'max_completion_tokens', capabilityValidation: { requests: 7, tools: 'unconfirmed' } })
    expect(mocks.fetch).toHaveBeenCalledTimes(7)
  })
})
