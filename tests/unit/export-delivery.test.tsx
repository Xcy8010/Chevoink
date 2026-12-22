// @vitest-environment jsdom
import { StrictMode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AgentPanel } from '../../src/features/studio/agent/components/AgentPanel'
import { useAgentStore } from '../../src/features/studio/agent/agentStore'
import { Blob as NodeBlob } from 'node:buffer'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useShellStore } from '../../src/store/useShellStore'
import { ToastProvider } from '../../src/components/ui/Toast'
import { useToast } from '../../src/components/ui/toast-context'
import { exportReplies } from '../../src/features/studio/agent/lib/export-replies'
import { AgentExport } from '../../src/features/studio/agent/components/AgentExport'
import { ExportFileLink } from '../../src/features/studio/components/ExportFileLink'
import { fetchAgentExport, saveExport } from '../../src/features/studio/lib/export-delivery'
import { AgentMarkdownText } from '../../src/features/studio/agent/components/AgentMarkdownText'
import { buildZipBuffer } from '../../api/lib/zip-writer'

const mocks = vi.hoisted(() => ({ download: vi.fn(), invoke: vi.fn(), info: vi.fn() }))
vi.mock('../../src/features/studio/lib/export-download', () => ({ triggerBlobDownload: mocks.download }))
vi.mock('../../src/lib/desktop-update', () => ({ getDesktopInfo: mocks.info }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
const url = '/api/agent/exports/655a90ef-2529-434e-b26a-9f9e1d979682'
const name = '合成小说-一键导出.zip'
const blob = new NodeBlob([buildZipBuffer([{ path: '作品/正文/第一章.txt', data: Buffer.from('合成正文') }])]) as unknown as Blob
const owner = () => true
afterEach(() => {
  cleanup()
  useShellStore.setState({ sessionUser: null })
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps a ZIP outside the folded process even when optional advice was unavailable', () => {
  const display = { kind: 'exportReady', downloadUrl: url, fileName: name, detail: '三章' }
  const part = { type: 'tool-call', callId: 'call', toolName: 'novel_export', status: 'failed', display }
  const message = { role: 'assistant', id: 'tool', parts: [part, part] }
  const result = exportReplies([message] as never, new Map([['tool', { firstId: 'tool', lastId: 'final', ops: 1, hasAuthorOutput: true }]]),
    new Set([JSON.stringify(['tool', null, 'call'])]))
  expect(result.get('final')).toEqual([{ url, name, detail: '三章', live: true }])
})

it('downloads a live receipt once across StrictMode and remounts, never on historical render', async () => {
  useShellStore.setState({ sessionUser: { id: 'owner' } as never })
  const fetch = vi.fn().mockResolvedValue({ ok: true, blob: async () => blob })
  vi.stubGlobal('fetch', fetch)
  const row = (live: boolean) => <StrictMode><AgentExport item={{ url, name, detail: '三章', live }} owner="owner" /></StrictMode>
  const view = render(row(false))
  expect(fetch).not.toHaveBeenCalled()
  view.rerender(row(true))
  await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1))
  view.unmount()
  render(row(true))
  await screen.findByRole('button', { name })
  expect(fetch).toHaveBeenCalledOnce()
  expect(mocks.download).toHaveBeenCalledOnce()
})

it('does not forward auth headers to an arbitrary URL or save after an account change', async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, blob: async () => blob })
  vi.stubGlobal('fetch', fetch)
  await expect(fetchAgentExport('https://example.org/steal', name, owner)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  const changed = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  await expect(fetchAgentExport(url, name, changed)).rejects.toThrow()
  expect(fetch).toHaveBeenCalledOnce()
  expect(mocks.download).not.toHaveBeenCalled()
})

it('opens only the desktop capability from the saved receipt', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('ChevoinkDesktop/1.0.12')
  mocks.info.mockResolvedValue({ exportFiles: 1 })
  const path = 'D:\\Downloads\\' + name
  mocks.invoke.mockResolvedValueOnce({ path, token: 'receipt' }).mockResolvedValueOnce(undefined)
  const file = await saveExport(blob, name, owner)
  render(<ExportFileLink file={file} />)
  fireEvent.click(screen.getByRole('button', { name: path }))
  expect(mocks.invoke).toHaveBeenLastCalledWith('desktop_open_export', { token: 'receipt' })
  expect(mocks.download).not.toHaveBeenCalled()
})

it('checks Android ownership before publishing and cancels on account change', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.19')
  let current = true
  const api = { begin: vi.fn(async () => ({ id: 'transfer' })), append: vi.fn(async () => { current = false }),
    cancel: vi.fn(async () => {}), finish: vi.fn(), open: vi.fn() }
  vi.stubGlobal('Capacitor', { Plugins: { ChevoinkExports: api } })
  await expect(saveExport(blob, name, () => current)).rejects.toThrow()
  expect(api.cancel).toHaveBeenCalledWith({ id: 'transfer' })
  expect(api.finish).not.toHaveBeenCalled()
  api.finish.mockResolvedValueOnce({ path: 'Download/Chevoink/' + name, token: 'local' })
  const file = await saveExport(blob, name, owner)
  expect(file.path).toBe('Download/Chevoink/' + name)
  await file.openNative?.()
  expect(api.open).toHaveBeenCalledWith({ token: 'local' })
  vi.stubGlobal('Capacitor', { Plugins: {} })
  expect((await saveExport(blob, name, owner)).saveFailed).toBe(true)
})

it('keeps export actions through other notifications until explicitly dismissed', async () => {
  vi.useFakeTimers()
  const openNative = vi.fn(async () => {})
  function Demo() {
    const toast = useToast()
    return <button onClick={() => {
      toast.pinSuccess('导出成功', <ExportFileLink file={{ name, blob, openNative }} compact />)
      for (let i = 0; i < 5; i++) toast.info('普通消息')
    }}>导出</button>
  }
  render(<ToastProvider><Demo /></ToastProvider>)
  fireEvent.click(screen.getByText('导出'))
  act(() => vi.advanceTimersByTime(60_000))
  expect(screen.queryByText('普通消息')).toBeNull()
  fireEvent.click(screen.getByText('打开文件'))
  expect(openNative).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByLabelText('关闭提示'))
  expect(screen.queryByText('导出成功')).toBeNull()
})

it('shows safe hover previews and never grants local access to prose', () => {
  render(<AgentMarkdownText text={'[网站](https://example.com/page) [本机](file:///C:/test.zip) [危险](javascript:alert)'} />)
  const link = screen.getByRole('link', { name: '网站' })
  expect(screen.getAllByRole('link')).toHaveLength(1)
  fireEvent.pointerEnter(link, { pointerType: 'mouse' })
  expect(screen.getByText('example.com')).toBeTruthy()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByText('example.com')).toBeNull()
})

it('shows the file beside a completed answer with collapsed tool history and no automatic redownload', async () => {
  const sessionId = 'book-export', runId = 'published'
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const fetch = vi.fn(async () => new Response(JSON.stringify({ success: true, data: null })))
  vi.stubGlobal('fetch', fetch)
  const createdAt = '2026-12-16T10:00:00Z'
  const display = { kind: 'exportReady', fileName: name, downloadUrl: url, detail: '420章' }
  const history = [
    { runId, createdAt, id: 'ask', role: 'user', parts: [{ type: 'text', text: '导出全书' }] },
    { runId, createdAt, id: 'receipt', role: 'assistant', parts: [{ type: 'tool-call', callId: 'c', toolName: 'novel_export',
      title: '一键导出', args: {}, status: 'success', display }] },
    { runId, createdAt, completedAt: createdAt, id: 'answer', role: 'assistant', parts: [{ type: 'text', text: '全书已打包。' }] },
  ]
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })
  useAgentStore.getState().restoreMessages(history as never, sessionId)
  try {
    render(<QueryClientProvider client={client}><ToastProvider>
      <AgentPanel novelId="book" novelName="合成作品" sessionId={sessionId} ensureSession={async () => sessionId} />
    </ToastProvider></QueryClientProvider>)
    // The receipt can appear before the lazy activity history finishes loading.
    // Check its placement and download behavior after the history has settled.
    await screen.findByRole('button', { name })
    await act(async () => { await vi.dynamicImportSettled() })
    const file = screen.getByRole('button', { name })
    expect(file.closest('#agent-message-answer')).toBeTruthy()
    expect(file.closest('[hidden], [aria-hidden="true"]')).toBeNull()
    expect(fetch.mock.calls.flat()).not.toContain(url)
  } finally { cleanup(); useAgentStore.getState().resetRun(); client.clear() }
})
