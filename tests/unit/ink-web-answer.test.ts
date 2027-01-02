import { beforeEach, describe, expect, it, vi } from 'vitest'
import { preparePublicSearch } from '../../api/lib/ink-assistant/web-answer.js'
import { receipt, tariff } from './ink-assistant.fixture.js'
import type { Draft, InkModel } from '../../api/lib/ink-assistant/model.js'

const mocks = vi.hoisted(() => ({ native: vi.fn(), backend: vi.fn() }))
vi.mock('../../api/lib/native-web-search.js', () => ({ nativeWebSearch: mocks.native }))
vi.mock('../../api/lib/web-search-service.js', () => ({ searchWeb: mocks.backend }))
const route = { model: 'fixture', apiKey: 'fixture', provider: 'fixture' }
const query = '常州今天天气'
const draft: Draft = { tariff, maxOutput: 650, ceiling: 2000000, messages: [], publicWeb: { query, stage: 'search' } }
const prepare = vi.fn<InkModel['prepare']>(async () => async () => receipt('多云'))
const send = () => preparePublicSearch(route, query, draft, prepare)!()
beforeEach(() => { vi.clearAllMocks() })
describe('public lookup billing boundary', () => {
  it('settles the native response without sending it to another model', async () => {
    mocks.native.mockImplementationOnce(async (_route, _query, _limit, _signal, hooks) => {
      hooks.receipt('response', { input_tokens: 12000, output_tokens: 220 })
      return { answer: '晴', results: [{ url: 'https://weather.example.com' }] }
    })
    expect(await send()).toMatchObject({ receipt: 'response', answer: expect.stringContaining('weather.example.com'), usage: { input: 12000, output: 220 } })
    expect(mocks.backend).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
  })
  it('falls back to the configured backend and summarizes in the same Ink hold', async () => {
    mocks.native.mockResolvedValueOnce(null)
    mocks.backend.mockResolvedValueOnce({ results: [{ title: '天气', url: 'https://weather.example.com', snippet: '多云' }] })
    expect((await send()).answer).toBe('多云')
    expect(mocks.backend).toHaveBeenCalledOnce()
    expect(prepare.mock.calls[0][0].publicWeb).toBeUndefined()
    expect(prepare.mock.calls[0][0].messages[1].content).toContain('weather.example.com')
  })
  it('never retries an unacknowledged dispatch', async () => {
    mocks.native.mockRejectedValueOnce(Error('timeout'))
    await expect(send()).rejects.toThrow('timeout')
    expect(mocks.backend).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
  })
})
