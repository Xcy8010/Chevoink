// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentApiError } from '../../src/features/studio/agent/agentApi'
import { useRunControls, type ContinueModelIntent } from '../../src/features/studio/agent/components/use-run-controls'
import type { PendingQuestion } from '../../src/features/studio/agent/agentStore'
import type { PendingAgentQuestion } from '../../shared/contracts/agent-events'

const mocks = vi.hoisted(() => ({ resume: vi.fn(), note: vi.fn(), stop: vi.fn(), approval: vi.fn(), question: vi.fn(), begin: vi.fn(), restore: vi.fn(), clearQuestion: vi.fn(), refreshQuestion: vi.fn() }))
vi.mock('../../src/features/studio/agent/agentApi', async importOriginal => ({
  AgentApiError: (await importOriginal<typeof import('../../src/features/studio/agent/agentApi')>()).AgentApiError,
  continueAgentLoopRun: mocks.resume, stopAgentLoopRun: mocks.stop,
  resolveAgentApproval: mocks.approval, resolveAgentQuestion: mocks.question,
}))
vi.mock('../../src/features/studio/agent/agentStore', () => ({
  isRunActive: (phase: string) => phase === 'running',
  useAgentStore: { getState: () => ({ beginRun: mocks.begin, resumeRun: mocks.restore, noteResumeableRun: mocks.note }) },
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })

function fixture(selectedModelRef?: { current: ContinueModelIntent | null }, pendingQuestion?: PendingQuestion | PendingAgentQuestion) {
  const connect = vi.fn(), setActionError = vi.fn(), refreshHistory = vi.fn()
  const hook = renderHook(({ sessionId, runId }) => useRunControls({
    sessionId, runId, resumeableRunId: null, phase: runId ? 'running' : 'idle',
    pendingApproval: null, pendingQuestion: pendingQuestion ?? null, connect, setActionError, selectedModelRef, refreshHistory,
    clearPendingQuestion: mocks.clearQuestion, refreshPendingQuestion: mocks.refreshQuestion,
  }), { initialProps: { sessionId: 'a', runId: 'run' as string | null } })
  return { ...hook, connect, setActionError, refreshHistory }
}

it('deduplicates concurrent resume clicks and connects once', async () => {
  let finish!: (value: { runId: string; eventStartSeq?: number }) => void
  mocks.resume.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  const { result, connect } = fixture()
  let first!: Promise<void>, second!: Promise<void>
  act(() => { first = result.current.handleContinue(); second = result.current.handleContinue() })
  expect(mocks.resume).toHaveBeenCalledTimes(1)
  await act(async () => { finish({ runId: 'resumed', eventStartSeq: 12704 }); await Promise.all([first, second]) })
  expect(connect).toHaveBeenCalledExactlyOnceWith('resumed', 12704, undefined, undefined)
  expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('resumed', 'a', undefined, 12704)
  expect(mocks.begin).not.toHaveBeenCalled()
})

it('sends the current question identity and leaves its submission error with the question card', async () => {
  const question = { callId: 'call-1', requestId: 'request-1', question: '从哪里开始？', options: [] }
  mocks.question.mockRejectedValueOnce(new Error('提交失败')).mockResolvedValueOnce({ resolved: true })
  const { result, setActionError } = fixture(undefined, question)
  await expect(result.current.handleResolveQuestion({ answer: '夜市' })).rejects.toThrow('提交失败')
  expect(setActionError).not.toHaveBeenCalled()
  await expect(result.current.handleResolveQuestion({ answer: '夜市' })).resolves.toBe(true)
  expect(mocks.question).toHaveBeenLastCalledWith('run', { callId: 'call-1', requestId: 'request-1', answer: '夜市' })
})

it('sends a batch or cancellation as an atomic decision on the original call', async () => {
  const prompt = { question: '从哪里开始？', options: [] }
  const { result } = fixture(undefined, { callId: 'batch', requestId: 'request-2', ...prompt, questions: [prompt, prompt] })
  mocks.question.mockResolvedValue({ resolved: true })
  await expect(result.current.handleResolveQuestion({ answers: ['夜市', '第三人称'] })).resolves.toBe(true)
  await expect(result.current.handleResolveQuestion({ cancelled: true })).resolves.toBe(true)
  expect(mocks.question.mock.calls).toEqual([
    ['run', { callId: 'batch', requestId: 'request-2', answers: ['夜市', '第三人称'] }],
    ['run', { callId: 'batch', requestId: 'request-2', cancelled: true }],
  ])
})

const savedQuestion = { runId: 'source-run', callId: 'source-call', requestId: 'saved-request', question: '接下来怎么写？', options: [] }

it.each([undefined, true] as const)('connects a restored stopped question using its admitted observation policy (%s)', async observerIndependent => {
  const { result, rerender, connect } = fixture(undefined, { ...savedQuestion, state: 'stopped' })
  rerender({ sessionId: 'a', runId: null })
  mocks.question.mockResolvedValue({ resolved: true, runId: 'new-attempt', observerIndependent })

  await expect(result.current.handleResolveQuestion({ answer: '从调查员视角继续' })).resolves.toBe(true)
  expect(mocks.question).toHaveBeenCalledExactlyOnceWith('source-run', { callId: 'source-call', requestId: 'saved-request', answer: '从调查员视角继续' })
  expect(mocks.clearQuestion).toHaveBeenCalledExactlyOnceWith('saved-request')
  expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('new-attempt', 'a', null, undefined, 'source-run')
  expect(connect).toHaveBeenCalledExactlyOnceWith('new-attempt', 0, undefined, observerIndependent)
})

it('renders the persisted author answer as a distinct new round after a completed question', async () => {
  const { result, rerender } = fixture(undefined, { ...savedQuestion, state: 'completed' })
  rerender({ sessionId: 'a', runId: null })
  mocks.question.mockResolvedValue({ resolved: true, runId: 'new-attempt', messageId: 'admitted-answer' })
  await expect(result.current.handleResolveQuestion({ answer: '继续大纲' })).resolves.toBe(true)
  expect(mocks.begin).toHaveBeenCalledExactlyOnceWith('new-attempt', '继续大纲', 'a', undefined, null, 'admitted-answer', null)
  expect(mocks.restore).not.toHaveBeenCalled()
})
it('stops the persisted waiting run after refresh and rereads the original request', async () => {
  const { result, rerender } = fixture(undefined, { ...savedQuestion, state: 'waiting' })
  rerender({ sessionId: 'a', runId: null })
  mocks.stop.mockResolvedValue({ stopped: true })

  await act(async () => { await result.current.handleStop() })
  expect(mocks.stop).toHaveBeenCalledExactlyOnceWith('source-run')
  expect(mocks.refreshQuestion).toHaveBeenCalledOnce()
})

it('a decision confirmed after leaving the session clears its own draft without connecting that run', async () => {
  let finish!: (value: { resolved: boolean; runId: string }) => void
  mocks.question.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const { result, rerender, connect } = fixture(undefined, { ...savedQuestion, state: 'stopped' })
  const submission = result.current.handleResolveQuestion({ answer: '从这里继续' })
  rerender({ sessionId: 'b', runId: 'new-run' })
  finish({ resolved: true, runId: 'old-resume' })

  await expect(submission).resolves.toBe(true)
  expect(mocks.restore).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
})

it.each([
  { connectionStopToken: 'resumed-connection-owner', observerIndependent: undefined },
  { connectionStopToken: undefined, observerIndependent: true },
])('one Continue preserves the original task and observation policy ($observerIndependent)', async observation => {
  mocks.resume.mockResolvedValue({ runId: 'run', status: 'running', eventStartSeq: 100, ...observation })
  const model = { modelTier: 'standard' as const, reasoningEffort: 'medium' as const }
  const selectedModelRef = { current: { runId: 'run', model } }
  const { result, connect, setActionError } = fixture(selectedModelRef)
  await act(async () => { await result.current.handleContinue() })
  expect(mocks.resume).toHaveBeenCalledExactlyOnceWith('run', model)
  expect(selectedModelRef.current).toBeNull()
  expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('run', 'a', undefined, 100)
  expect(connect).toHaveBeenCalledExactlyOnceWith('run', 100, observation.connectionStopToken, observation.observerIndependent)
  expect(setActionError).toHaveBeenCalledExactlyOnceWith(null)
})

it('reconciles a lost continuation response without silently resubmitting', async () => {
  mocks.resume.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const { result, connect, setActionError, refreshHistory } = fixture()
  await act(async () => { await result.current.handleContinue() })
  expect(mocks.resume).toHaveBeenCalledOnce()
  expect(refreshHistory).toHaveBeenCalledOnce()
  expect(setActionError).toHaveBeenLastCalledWith('无法连接，请检查你的互联网。')
  expect(connect).not.toHaveBeenCalled()
  expect(mocks.restore).not.toHaveBeenCalled()
})

it('does not restore or connect when ordinary continuation is rejected', async () => {
  mocks.resume.mockRejectedValue(new Error('continue unavailable'))
  const { result, connect, setActionError } = fixture()
  await act(async () => { await result.current.handleContinue() })
  expect(mocks.resume).toHaveBeenCalledOnce()
  expect(connect).not.toHaveBeenCalled()
  expect(mocks.restore).not.toHaveBeenCalled()
  expect(setActionError).toHaveBeenLastCalledWith('continue unavailable')
})

it('passes the current free or BYOK model selection when continuing a run', async () => {
  mocks.resume.mockResolvedValue({ runId: 'resumed' })
  const model = { modelTier: 'custom' as const, customModelId: 'byok-1', reasoningEffort: 'xhigh' as const }
  const selectedModelRef = { current: { runId: 'run', model } }
  const { result } = fixture(selectedModelRef)

  await act(async () => { await result.current.handleContinue() })

  expect(mocks.resume).toHaveBeenCalledExactlyOnceWith('run', model)
})

it('continues using the original model when the explicit choice belongs to a different run', async () => {
  mocks.resume.mockResolvedValue({ runId: 'run' })
  const { result } = fixture({ current: { runId: 'previous-run', model: { modelTier: 'ultimate' } } })
  await act(async () => { await result.current.handleContinue() })
  expect(mocks.resume).toHaveBeenCalledExactlyOnceWith('run', null)
})

it('does not hydrate an old resume into another window', async () => {
  let finish!: (value: { runId: string; eventStartSeq?: number }) => void
  mocks.resume.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  const { result, rerender, connect } = fixture()
  let pending!: Promise<void>
  act(() => { pending = result.current.handleContinue() })
  rerender({ sessionId: 'b', runId: 'run-b' })
  await act(async () => { finish({ runId: 'old' }); await pending })
  expect(connect).not.toHaveBeenCalled()
  expect(mocks.begin).not.toHaveBeenCalled()
  expect(mocks.restore).not.toHaveBeenCalled()
})

it('does not display an old stop failure in another task', async () => {
  let fail!: (error: Error) => void
  mocks.stop.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
  const { result, rerender, setActionError } = fixture()
  let pending!: Promise<void>
  act(() => { pending = result.current.handleStop() })
  expect(result.current.stoppingRunId).toBe('run')
  rerender({ sessionId: 'b', runId: 'run-b' })
  await act(async () => { fail(new Error('old failure')); await pending })
  expect(setActionError).not.toHaveBeenCalled()
  expect(result.current.stoppingRunId).toBeNull()
})

it('does not restore a late continue response over a newer run in the same session', async () => {
  let finish!: (value: { runId: string; eventStartSeq?: number }) => void
  mocks.resume.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const { result, rerender, connect } = fixture()
  let pending!: Promise<void>
  act(() => { pending = result.current.handleContinue() })
  rerender({ sessionId: 'a', runId: 'new-run' })
  await act(async () => { finish({ runId: 'run' }); await pending })
  expect(connect).not.toHaveBeenCalled()
  expect(mocks.restore).not.toHaveBeenCalled()
})

it('reports a stale custom model as a recoverable pause without dispatch or automatic retry', async () => {
  const model = { modelTier: 'custom' as const, customModelId: 'one', customModelRevision: 3 }
  const selected = { current: { runId: 'run', model } }
  mocks.resume.mockRejectedValueOnce(new AgentApiError('配置已更改', 409, 'MODEL_CONFIGURATION_CHANGED'))
  const { result, connect } = fixture(selected)
  await act(async () => { await result.current.handleContinue() })
  expect(mocks.resume).toHaveBeenCalledExactlyOnceWith('run', model)
  expect(mocks.note).toHaveBeenCalledWith('run', expect.objectContaining({ code: 'MODEL_CONFIGURATION_CHANGED' }))
  expect(connect).not.toHaveBeenCalled()
  expect(mocks.restore).not.toHaveBeenCalled()
})

it('checks the same run on a pending receipt and connects only after reconciliation', async () => {
  const { result, connect } = fixture()
  mocks.resume.mockRejectedValueOnce(new AgentApiError('待核对', 409, 'MODEL_RECEIPT_PENDING'))
    .mockRejectedValueOnce(new AgentApiError('待核对', 409, 'MODEL_RECEIPT_PENDING'))
    .mockResolvedValueOnce({ runId: 'resumed', eventStartSeq: 3 })
  await act(() => result.current.handleContinue())
  expect(mocks.note).toHaveBeenCalledWith('run', expect.objectContaining({ code: 'MODEL_RECEIPT_PENDING' }))
  expect(connect).not.toHaveBeenCalled()
  await act(() => result.current.handleContinue())
  expect(connect).not.toHaveBeenCalled()
  expect(mocks.restore).not.toHaveBeenCalled()
  await act(() => result.current.handleContinue())
  expect(mocks.resume.mock.calls).toEqual([['run', null], ['run', null], ['run', null]])
  expect(connect).toHaveBeenCalledOnce()
})
