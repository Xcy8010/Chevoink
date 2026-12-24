// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useChapterPersistence } from '../../src/features/studio/components/use-chapter-persistence'
import { useChapterSnapshot } from '../../src/features/studio/components/use-chapter-snapshot'
import LocalFirstTextarea from '../../src/features/studio/components/LocalFirstTextarea'
import { adoptChapterResult, cacheChapterResult } from '../../src/features/studio/components/chapter-stream-handoff'
import { getChapterContent } from '../../src/features/studio/api'
import { ApiClientError } from '../../src/app/api-client'
import { acknowledgeAcceptedChapterBase, archivedChapterCopies, chapterRecoveryKey, listChapterCopies, readChapterEdits, retireChapterCopy, storeChapterEdits, viewSyncedChapter } from '../../src/features/studio/lib/chapter-recovery'
import * as delivery from '../../src/features/studio/lib/export-download'
import ChapterDraftChoice from '../../src/features/studio/components/ChapterDraftChoice'
import type { AgentStreamEvent, Chapter } from '../../shared/contracts/index.js'
import type { ChapterDraftState, ChapterPendingReview, SaveState } from '../../src/features/studio/types'

const api = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn() }))
vi.mock('../../src/features/studio/api', () => ({ getChapterContent: api.read, createChapterDraft: vi.fn(), updateChapterDraft: api.update }))
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.restoreAllMocks(); vi.clearAllMocks() })
const base = { title: '章', summary: '', status: 'draft' as const, visibility: 'private' as const, orderIndex: 1, revision: 1, localOnly: false }
const saved = (id: string, content: string, novelId = 'novel', revision = 1) => ({ ...base, id, content, novelId, revision, updatedAt: '2026-10-03T00:00:00Z', wordCount: content.length } as unknown as Chapter)
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }

it('selects review evidence only when it uniquely matches the visible chapter text', () => {
  const onCommit = vi.fn()
  const onSelectionChange = vi.fn()
  const text = '钥匙交给老陈。钥匙放在门边。'
  const update = (quote: string) => <LocalFirstTextarea aria-label="审阅正文" value={text} onCommit={onCommit}
    onSelectionChange={onSelectionChange} reviewEvidence={{ text: quote }} />
  const view = render(update('钥匙交给老陈。'))
  const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '审阅正文' })
  expect(textarea.selectionStart).toBe(0)
  expect(textarea.selectionEnd).toBe(7)
  expect(onSelectionChange).toHaveBeenLastCalledWith({ start: 0, end: 7, text: '钥匙交给老陈。', startLine: 1, endLine: 1 })
  textarea.setSelectionRange(2, 2)
  view.rerender(update('钥匙'))
  view.rerender(update('没有这句原文。'))
  expect(textarea.selectionStart).toBe(2)
  expect(textarea.selectionEnd).toBe(2)
  expect(textarea.value).toBe(text)
  expect(onCommit).not.toHaveBeenCalled()
})

it.each([false, true])('preserves chapter input against its original revision when a newer snapshot arrives before commit (IME %s)', async ime => {
  const original = vi.fn(), newer = vi.fn()
  const editor = (value: string, commit: (text: string) => void) =>
    <LocalFirstTextarea aria-label="正文" resetKey="chapter" recoveryKey="author-chapter" value={value} onCommit={commit} />
  const view = render(editor('初稿', original))
  const input = screen.getByRole('textbox', { name: '正文' })
  if (ime) fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '作者正在输入' } })
  view.rerender(editor('其他位置已保存', newer))
  if (ime) {
    fireEvent.change(input, { target: { value: '作者正在输入的' } })
    fireEvent.compositionEnd(input)
    fireEvent.change(input, { target: { value: '作者正在输入的字' } })
  }
  await waitFor(() => expect(original).toHaveBeenCalledWith(ime ? '作者正在输入的字' : '作者正在输入'))
  expect(newer).not.toHaveBeenCalled()
})

function Workflow({ novelId = 'novel', userId, scope = 'task-a', hydratedScope = scope, acceptedChanges }: { novelId?: string; userId?: string; scope?: string; hydratedScope?: string; acceptedChanges?: readonly { chapterId: string; title: string; revision: number; before: string; after: string }[] }) {
  const [draft, setDraft] = useState<ChapterDraftState | null>({ ...base, id: 'a', content: 'A原文' })
  const [dirty, setDirty] = useState(false), [selected, setSelected] = useState<string | null>('a')
  const [saveState, setSaveState] = useState<SaveState>('idle'), [, setMessage] = useState(''), [, setSavedAt] = useState<string | null>(null)
  const draftRef = useRef(draft), dirtyRef = useRef(dirty), selectedRef = useRef(selected), reviews = useRef<ChapterPendingReview[]>([])
  draftRef.current = draft; dirtyRef.current = dirty; selectedRef.current = selected
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['studio-chapter', novelId, selected], queryFn: () => getChapterContent(novelId, selected!), enabled: Boolean(scope && scope === hydratedScope && selected === 'b'), retry: false })
  const [historyRequest, setHistoryRequest] = useState<{ key: string; nonce: number }>()
  const choice = useChapterSnapshot({ historyRequest, acceptedChanges, data: query.data, selectedChapterId: selected, novelId, userId, scope, hydratedScope, draftRef, dirtyRef,
    setDraft, setDirty, setSaveState, setLastSavedAt: setSavedAt, setSaveMessage: setMessage })
  const persist = useChapterPersistence({ activeNovelId: novelId, userId, chapterDraft: draft, chapterDirty: dirty,
    recoveryPending: Boolean(choice), syncSavedChapter: row => client.setQueryData(['studio-chapter', novelId, row.id], row),
    chapterDraftStateRef: draftRef, pendingChapterReviewsRef: reviews, selectedChapterIdStateRef: selectedRef,
    setChapterDraft: setDraft, setChapterDirty: setDirty, setSelectedChapterId: setSelected,
    setChapterSaveState: setSaveState, setChapterSaveMessage: setMessage, setChapterLastSavedAt: setSavedAt,
    setChapters: vi.fn(), setSelectedTreeItemId: vi.fn(), setCurrentNovel: vi.fn(), syncStudioPayload: vi.fn(), promptConfirmPendingChapterReview: vi.fn() })
  return <><button onClick={() => { if (dirtyRef.current) void persist('auto'); setSelected('b'); setDraft(null) }}>打开B</button>
    <button onClick={() => {
      const owner = { novelId, scope, sessionId: 'session' }
      const event = { type: 'tool.result', runId: 'run', callId: 'call', toolName: 'chapter_write', ok: true, ts: '',
        display: { kind: 'chapterDiff', chapterId: 'b', chapterTitle: '章', before: '旧B', after: 'B工具已保存', appliedDirectly: true, revision: 2 } } as Extract<AgentStreamEvent, { type: 'tool.result' }>
      adoptChapterResult({ event, origin: owner, current: owner, activeSessionId: 'session', activeRunId: 'run',
        selectedChapterId: selectedRef.current, dirty: dirtyRef.current, draft: draftRef.current },
      { ...base, id: 'b', content: 'B工具已保存', revision: 2 }, { draftRef, dirtyRef, setDraft, setDirty, setSaveState })
    }}>B工具结果</button>
    <button onClick={() => { const key = chapterRecoveryKey(userId, novelId, selected ?? 'b'); if (key) setHistoryRequest({ key, nonce: Date.now() }) }}>本地草稿记录</button>
    <span data-testid="state">{selected}:{dirty ? 'dirty' : 'clean'}:{saveState}</span>
    {choice && <ChapterDraftChoice {...choice} />}
    {draft ? <LocalFirstTextarea aria-label="正文" resetKey={`${scope}:${draft.id}`} recoveryKey={choice ? undefined : chapterRecoveryKey(userId, novelId, draft.id)} value={draft.content} onCommit={content => {
      const next = { ...draft, content }
      storeChapterEdits(chapterRecoveryKey(userId, novelId, draft.id), next)
      draftRef.current = next; dirtyRef.current = true; setDraft(next); setDirty(true)
    }} /> : <span>载入中</span>}</>
}
function mount(props: Parameters<typeof Workflow>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(<QueryClientProvider client={client}><Workflow {...props} /></QueryClientProvider>)
  return { ...view, client, rerenderWorkflow: (next: Parameters<typeof Workflow>[0]) => view.rerender(<QueryClientProvider client={client}><Workflow {...next} /></QueryClientProvider>) }
}

const replacement = { type: 'tool.result', runId: 'r', callId: 'c', toolName: 'chapter_edit_range', ok: true,
  display: { kind: 'chapterDiff', chapterId: 'b', chapterTitle: '章', before: '「回家。」', after: '“回家。”', appliedDirectly: true, revision: 2 }
} as Extract<AgentStreamEvent, { type: 'tool.result' }>

it('shows a same-length replacement even if an older read finishes late, and retains a newer cached revision', async () => {
  const late = deferred<Chapter>()
  api.read.mockResolvedValueOnce(saved('b', '「回家。」')).mockReturnValueOnce(late.promise)
  const { client } = mount({ userId: 'replacement-reader' })
  const queryKey = ['studio-chapter', 'novel', 'b']
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  await screen.findByDisplayValue('「回家。」')
  const pending = client.refetchQueries({ queryKey })
  cacheChapterResult(client, 'novel', replacement)
  await screen.findByDisplayValue('“回家。”')
  await act(async () => { late.resolve(saved('b', '「回家。」')); await pending })
  expect(client.getQueryState(queryKey)?.fetchStatus).toBe('idle')
  expect(client.getQueryData<Chapter>(queryKey)?.content).toBe('“回家。”')
  client.setQueryData(queryKey, saved('b', '作者后改', 'novel', 3))
  cacheChapterResult(client, 'novel', replacement)
  await screen.findByDisplayValue('作者后改')
  expect(api.update).not.toHaveBeenCalled()
})

it('renders the saved replacement while preserving a conflicting unsynced author copy for recovery', async () => {
  const userId = 'replacement-writer'
  api.read.mockResolvedValueOnce(saved('b', '「回家。」'))
  const { client } = mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  const input = await screen.findByDisplayValue('「回家。」')
  fireEvent.change(input, { target: { value: '手动改过的对白' } })
  fireEvent.blur(input)
  cacheChapterResult(client, 'novel', replacement)
  await screen.findByDisplayValue('“回家。”')
  expect(readChapterEdits(chapterRecoveryKey(userId, 'novel', 'b'))?.content).toBe('手动改过的对白')
  fireEvent.click(screen.getByRole('radio', { name: /本地草稿/ }))
  fireEvent.click(screen.getByRole('button', { name: '恢复本地草稿' }))
  expect((screen.getByRole('textbox', { name: '正文' }) as HTMLTextAreaElement).value).toBe('手动改过的对白')
  expect(api.update).not.toHaveBeenCalled()
})

it('captures typing and selection before debounce on expiry and resumes only the original account, preserving revision conflicts', async () => {
  const key = chapterRecoveryKey('writer', 'novel', 'b')
  const open = async (userId: string) => {
    const view = mount({ userId })
    fireEvent.click(screen.getByRole('button', { name: '打开B' }))
    const input = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '正文' })
    return { ...view, input }
  }
  api.read.mockResolvedValue(saved('b', '已同步'))
  const original = await open('writer')
  original.input.focus()
  fireEvent.compositionStart(original.input)
  fireEvent.change(original.input, { target: { value: '仍未同步的最后输入' } })
  original.input.setSelectionRange(2, 6)
  original.input.scrollTop = 125
  act(() => window.dispatchEvent(new Event('chevoink:session-expired')))
  expect(readChapterEdits(key)).toMatchObject({ content: '仍未同步的最后输入', revision: 1 })
  original.unmount()
  sessionStorage.clear()
  const other = await open('other')
  expect(other.input.value).toBe('已同步')
  expect(other.input.scrollTop).toBe(0)
  other.unmount()
  api.read.mockResolvedValue(saved('b', '服务端新版本', 'novel', 2))
  api.update.mockResolvedValue(saved('b', '仍未同步的最后输入', 'novel', 3))
  const resumed = await open('writer')
  expect(resumed.input.value).toBe('服务端新版本')
  expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '所选草稿正文' })).value).toBe('仍未同步的最后输入')
  expect(api.update).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('radio', { name: /本地草稿/ }))
  fireEvent.click(screen.getByRole('button', { name: '恢复本地草稿' }))
  expect(resumed.input.value).toBe('仍未同步的最后输入')
  expect([resumed.input.selectionStart, resumed.input.selectionEnd, resumed.input.scrollTop]).toEqual([2, 6, 125])
  expect(document.activeElement).toBe(resumed.input)
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('b:clean:saved'), { timeout: 2400 })
  expect(api.update).toHaveBeenCalledExactlyOnceWith('novel', 'b', expect.objectContaining({ expectedRevision: 2, content: '仍未同步的最后输入' }))
  expect(readChapterEdits(key)).toBeUndefined()
})

it('reopens independent drafts from closed browser tabs and saves only the explicitly selected copy', async () => {
  // Each isolated module represents a separate page's JS heap, sharing this origin's localStorage.
  const key = chapterRecoveryKey('reopened-writer', 'novel', 'b')!
  vi.resetModules()
  const tab1 = await import('../../src/features/studio/lib/chapter-recovery')
  vi.resetModules()
  const tab2 = await import('../../src/features/studio/lib/chapter-recovery')
  tab1.storeChapterEdits(key, { ...base, content: '第一份未同步正文' })
  tab2.adoptChapterCopy(key, tab2.listChapterCopies(key)[0])
  tab2.storeChapterEdits(key, { ...base, content: '第二份未同步正文' })
  sessionStorage.clear()
  api.read.mockResolvedValue(saved('b', '服务端正文'))
  api.update.mockResolvedValue(saved('b', '第一份未同步正文', 'novel', 2))
  mount({ userId: 'reopened-writer' })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  const selector = await screen.findByRole('combobox', { name: '本地草稿' })
  expect(screen.getAllByRole('option')).toHaveLength(2)
  expect(api.update).not.toHaveBeenCalled()
  const first = listChapterCopies(key).find(copy => copy.edits.content === '第一份未同步正文')!
  fireEvent.change(selector, { target: { value: first.slot } })
  expect((screen.getByRole('textbox', { name: '所选草稿正文' }) as HTMLTextAreaElement).value).toBe('第一份未同步正文')
  fireEvent.click(screen.getByRole('radio', { name: /本地草稿/ }))
  fireEvent.click(screen.getByRole('button', { name: '恢复本地草稿' }))
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('b:clean:saved'), { timeout: 2400 })
  expect(api.update).toHaveBeenCalledExactlyOnceWith('novel', 'b', expect.objectContaining({ content: '第一份未同步正文', expectedRevision: 1 }))
  expect(listChapterCopies(key).map(copy => copy.edits.content)).toEqual(['第二份未同步正文'])
})

it('keeps a quota-failed draft in memory through reauthentication and prompts before closing until it is backed up', () => {
  const key = chapterRecoveryKey('limited-storage-writer', 'novel', 'b')!
  const failure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  expect(storeChapterEdits(key, { ...base, content: '待备份' })).toBe(false)
  expect(listChapterCopies(key).map(copy => copy.edits.content)).toEqual(['待备份'])
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  failure.mockRestore()
  expect(storeChapterEdits(key, { ...base, content: '待备份' })).toBe(true)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  expect(listChapterCopies(key)).toHaveLength(1)
})

it('keeps a shelved memory-only draft after typing into the synced chapter', () => {
  const key = chapterRecoveryKey('full-storage', 'novel', 'b')!
  const failure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  storeChapterEdits(key, { ...base, content: '未落盘的草稿' })
  const [original] = listChapterCopies(key)
  viewSyncedChapter(key, [original])
  expect(readChapterEdits(key)).toBeUndefined()
  failure.mockRestore()
  storeChapterEdits(key, { ...base, revision: 2, content: '从已同步版本继续' })
  expect(listChapterCopies(key).map(c => c.edits.content)).toContain('未落盘的草稿')
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  retireChapterCopy(key, original)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
})

it('removes a local draft when the server already has the same edits after a lost save response', async () => {
  const key = chapterRecoveryKey('writer', 'novel', 'b')
  storeChapterEdits(key, { ...base, content: '已经落盘' })
  api.read.mockResolvedValue(saved('b', '已经落盘', 'novel', 2))
  mount({ userId: 'writer' })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  await screen.findByDisplayValue('已经落盘')
  expect(readChapterEdits(key)).toBeUndefined()
  expect(screen.getByTestId('state').textContent).toBe('b:clean:saved')
  expect(api.update).not.toHaveBeenCalled()
})

it('reads a concurrent save once, lets the author view the server version, and keeps the local copy across refresh', async () => {
  const userId = 'concurrent-writer'
  const key = chapterRecoveryKey(userId, 'novel', 'b')
  api.read.mockResolvedValueOnce(saved('b', '共同底稿')).mockResolvedValue(saved('b', '另一个窗口的修订', 'novel', 2))
  api.update.mockRejectedValue(new ApiClientError('版本冲突', 409, undefined, 'CHAPTER_REVISION_CONFLICT'))
  const open = () => fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  const view = mount({ userId })
  open()
  const input = await screen.findByDisplayValue('共同底稿')
  fireEvent.change(input, { target: { value: '本窗口未提交的修改' } })
  fireEvent.blur(input)
  await waitFor(() => expect(screen.getByRole('button', { name: '稍后处理' })).toBeTruthy(), { timeout: 2400 })
  expect(api.read).toHaveBeenCalledTimes(2)
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(readChapterEdits(key)?.content).toBe('本窗口未提交的修改')
  fireEvent.click(screen.getByRole('button', { name: '稍后处理' }))
  expect(await screen.findByDisplayValue('另一个窗口的修订')).toBeTruthy()
  view.unmount()
  mount({ userId })
  open()
  expect(await screen.findByDisplayValue('另一个窗口的修订')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '恢复本地草稿' })).toBeNull()
  expect(listChapterCopies(key).map(copy => copy.edits.content)).toEqual(['本窗口未提交的修改'])
  const current = screen.getByRole('textbox', { name: '正文' })
  fireEvent.change(current, { target: { value: '接着同步稿编辑' } })
  fireEvent.blur(current)
  expect(listChapterCopies(key).map(copy => copy.edits.content)).toContain('本窗口未提交的修改')
  expect(api.update).toHaveBeenCalledTimes(1)
})

it('restores text against the selected current revision without publishing a previously public local copy', async () => {
  const userId = 'changed-visibility'
  const key = chapterRecoveryKey(userId, 'novel', 'b')
  storeChapterEdits(key, { ...base, content: '保留此正文', status: 'published', visibility: 'public' })
  api.read.mockResolvedValue(saved('b', '已撤回的章节', 'novel', 5))
  api.update.mockResolvedValue(saved('b', '保留此正文', 'novel', 6))
  mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  fireEvent.click(await screen.findByRole('radio', { name: /本地草稿/ }))
  fireEvent.click(screen.getByRole('button', { name: '恢复本地草稿' }))
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('b:clean:saved'), { timeout: 2400 })
  expect(api.update).toHaveBeenCalledExactlyOnceWith('novel', 'b', expect.objectContaining({
    expectedRevision: 5, content: '保留此正文', status: 'draft', visibility: 'private',
  }))
})

it('accepts an identical conflict readback after a lost acknowledgement without a second write', async () => {
  api.read.mockResolvedValueOnce(saved('b', '旧稿')).mockResolvedValue(saved('b', '已保存的输入', 'novel', 2))
  api.update.mockRejectedValue(new ApiClientError('版本冲突', 409, undefined, 'CHAPTER_REVISION_CONFLICT'))
  mount({ userId: 'lost-ack' })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  const input = await screen.findByDisplayValue('旧稿')
  fireEvent.change(input, { target: { value: '已保存的输入' } })
  fireEvent.blur(input)
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('b:clean:saved'), { timeout: 2400 })
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(api.read).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: '恢复本地草稿' })).toBeNull()
})

it('loads B through a null draft and inherited dirty while A saves, preserving A payload and newer B typing', async () => {
  const saveA = deferred<Chapter>(), readB = deferred<Chapter>()
  api.update.mockReturnValue(saveA.promise); api.read.mockReturnValue(readB.promise)
  mount()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A作者修改' } })
  fireEvent.blur(screen.getByRole('textbox'))
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  expect(screen.getByText('载入中')).toBeTruthy()
  expect(api.update).toHaveBeenCalledWith('novel', 'a', expect.objectContaining({ content: 'A作者修改', expectedRevision: 1 }))
  await act(async () => { readB.resolve(saved('b', 'B已保存正文')); await readB.promise })
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('B已保存正文'))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'B新输入' } })
  fireEvent.blur(screen.getByRole('textbox'))
  await act(async () => { saveA.resolve(saved('a', 'A作者修改', 'novel', 2)); await saveA.promise })
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('B新输入')
  expect(screen.getByTestId('state').textContent).toContain('b:dirty')
})

it('does not hydrate an unowned transition or accept a previous novel response, then restores the incoming scope', async () => {
  const old = deferred<Chapter>(), next = deferred<Chapter>()
  api.read.mockImplementation(novel => novel === 'novel' ? old.promise : next.promise)
  const view = mount()
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  view.rerenderWorkflow({ novelId: 'novel-2', scope: 'task-b', hydratedScope: 'task-a' })
  await act(async () => { old.resolve(saved('b', '旧作品晚到正文')); await old.promise })
  expect(screen.queryByRole('textbox')).toBeNull()
  view.rerenderWorkflow({ novelId: 'novel-2', scope: 'task-b', hydratedScope: 'task-b' })
  await act(async () => { next.resolve(saved('b', '新任务正文', 'novel-2')); await next.promise })
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('新任务正文'))
  view.rerenderWorkflow({ novelId: 'novel', scope: 'task-a', hydratedScope: 'task-a' })
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('旧作品晚到正文'))
  view.rerenderWorkflow({ novelId: 'novel-2', scope: 'task-b', hydratedScope: 'task-b' })
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('新任务正文'))
})

it('clears inherited A dirty when B commits before its query, rejects old snapshots and preserves later B input', async () => {
  const saveA = deferred<Chapter>(), readB = deferred<Chapter>()
  api.update.mockReturnValue(saveA.promise); api.read.mockReturnValue(readB.promise)
  mount()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A待保存修改' } })
  fireEvent.blur(screen.getByRole('textbox'))
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  expect(screen.getByTestId('state').textContent).toContain('b:dirty')
  fireEvent.click(screen.getByRole('button', { name: 'B工具结果' }))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('B工具已保存')
  expect(screen.getByTestId('state').textContent).toBe('b:clean:saved')
  await act(async () => { readB.resolve(saved('b', 'B旧请求', 'novel', 1)); await readB.promise })
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('B工具已保存')
  await act(async () => { saveA.resolve(saved('a', 'A待保存修改', 'novel', 2)); await saveA.promise })
  expect(screen.getByTestId('state').textContent).toBe('b:clean:saved')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'B作者新输入' } })
  fireEvent.blur(screen.getByRole('textbox'))
  fireEvent.click(screen.getByRole('button', { name: 'B工具结果' }))
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('B作者新输入')
  expect(screen.getByTestId('state').textContent).toContain('b:dirty')
  expect(api.update).toHaveBeenCalledExactlyOnceWith('novel', 'a', expect.objectContaining({ content: 'A待保存修改' }))
})

it('compares the two versions and requires confirmation before discarding only the local draft', async () => {
  const userId = 'discard-test'
  const key = chapterRecoveryKey(userId, 'novel', 'b')!
  storeChapterEdits(key, { ...base, content: '旧稿' })
  api.read.mockResolvedValue(saved('b', '新正文', 'novel', 2))
  mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  fireEvent.click(await screen.findByRole('button', { name: '丢弃旧草稿' }))
  expect(screen.getByText(/ · 3 字/)).toBeTruthy()
  expect(screen.getByText(/ · 2 字/)).toBeTruthy()
  expect(screen.getByText('旧稿', { selector: 'span' }).closest('[data-kind]')?.getAttribute('data-kind')).toBe('added')
  expect(screen.getByText('新正文', { selector: 'span' }).closest('[data-kind]')?.getAttribute('data-kind')).toBe('removed')
  expect(listChapterCopies(key)).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '确认丢弃' }))
  expect(listChapterCopies(key)).toHaveLength(0)
  expect(api.update).not.toHaveBeenCalled()
})

it('retains the recovery copy until the author confirms a successful download', async () => {
  const userId = 'download-test'
  const key = chapterRecoveryKey(userId, 'novel', 'b')!
  storeChapterEdits(key, { ...base, content: '仅在本地' })
  api.read.mockResolvedValue(saved('b', '已同步', 'novel', 2))
  const download = vi.spyOn(delivery, 'triggerBlobDownload').mockImplementationOnce(() => { throw new Error('blocked') }).mockImplementation(() => {})
  mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  fireEvent.click(await screen.findByRole('button', { name: /下载本地草稿/ }))
  expect(screen.getByText(/操作未完成/)).toBeTruthy()
  expect(listChapterCopies(key)).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /下载本地草稿/ }))
  const reader = new FileReader()
  const text = new Promise(resolve => { reader.onload = () => resolve(reader.result) })
  reader.readAsText(download.mock.calls[1][0])
  expect(await text).toBe('# 章\n\n\n\n仅在本地')
  expect(download).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/\.md$/))
  expect(listChapterCopies(key)).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '已保存，清理草稿' }))
  expect(listChapterCopies(key)).toHaveLength(0)
  expect(api.update).not.toHaveBeenCalled()
  download.mockRestore()
})

it('clears line-ending-only differences without restoring or resaving', async () => {
  const userId = 'newline-test'
  const key = chapterRecoveryKey(userId, 'novel', 'b')!
  storeChapterEdits(key, { ...base, content: '甲\r\n乙' })
  api.read.mockResolvedValue(saved('b', '甲\n乙', 'novel', 2))
  mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  await waitFor(() => expect(listChapterCopies(key)).toHaveLength(0))
  expect(api.update).not.toHaveBeenCalled()
})

it('archives only a matching accepted original copy, retains independent edits and restores the archive after reopening', async () => {
  const userId = 'accepted-agent-recovery'
  const key = chapterRecoveryKey(userId, 'novel', 'b')!
  const old = { ...base, content: 'before', revision: 1 }
  storeChapterEdits(key, old)
  const after = { ...old, content: 'after', revision: 2 }
  acknowledgeAcceptedChapterBase(key, old, after, after)
  expect(archivedChapterCopies(key).map(copy => copy.edits.content)).toEqual(['before'])
  expect(listChapterCopies(key)).toHaveLength(1)
  sessionStorage.clear()
  api.read.mockResolvedValue(saved('b', 'after', 'novel', 2))
  const view = mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  await screen.findByDisplayValue('after')
  expect(screen.queryByRole('dialog')).toBeNull()
  view.unmount()
  mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  await screen.findByDisplayValue('after')
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '本地草稿记录' }))
  expect((await screen.findByRole('radio', { name: /已同步版本/ })).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(screen.getByRole('radio', { name: /本地草稿/ }))
  fireEvent.click(screen.getByRole('button', { name: '恢复本地草稿' }))
  expect((screen.getByRole('textbox', { name: '正文' }) as HTMLTextAreaElement).value).toBe('before')
  expect(api.update).not.toHaveBeenCalled()
})

it('never acknowledges an unproven newer or independently edited local draft as an accepted Agent base', () => {
  const key = chapterRecoveryKey('independent-accepted', 'novel', 'b')!
  const before = { ...base, content: 'old', revision: 1 }
  const after = { ...base, content: 'new', revision: 2 }
  storeChapterEdits(key, { ...before, content: 'separate edit' })
  acknowledgeAcceptedChapterBase(key, before, after, after)
  expect(archivedChapterCopies(key)).toHaveLength(0)
  expect(listChapterCopies(key)[0].edits.content).toBe('separate edit')
  storeChapterEdits(key, { ...before, revision: 2 })
  acknowledgeAcceptedChapterBase(key, before, after, after)
  expect(archivedChapterCopies(key)).toHaveLength(0)
})
it('does not prompt again for an old recovered base once historical accepted Agent evidence matches the server', async () => {
  const userId = 'historical-accepted-base'
  const key = chapterRecoveryKey(userId, 'novel', 'b')!
  storeChapterEdits(key, { ...base, content: 'before punctuation', revision: 1 })
  const after = saved('b', 'after punctuation', 'novel', 2)
  api.read.mockResolvedValue(after)
  const view = mount({ userId })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  view.rerenderWorkflow({ userId, acceptedChanges: [{ chapterId: 'b', title: after.title, revision: 2, before: 'before punctuation', after: 'after punctuation' }] })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(archivedChapterCopies(key)).toHaveLength(1)
  expect(api.update).not.toHaveBeenCalled()
})

it('archives stale status-only differences while an actual punctuation edit remains a genuine conflict', async () => {
  const key = chapterRecoveryKey('metadata-only', 'novel', 'b')!
  storeChapterEdits(key, { ...base, content: 'body', status: 'published', visibility: 'public', revision: 1 })
  api.read.mockResolvedValue(saved('b', 'body', 'novel', 2))
  const view = mount({ userId: 'metadata-only' })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  await screen.findByDisplayValue('body')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(archivedChapterCopies(key)).toHaveLength(1)
  view.unmount()
  const diffKey = chapterRecoveryKey('punctuation-only', 'novel', 'b')!
  storeChapterEdits(diffKey, { ...base, content: 'body!', revision: 1 })
  mount({ userId: 'punctuation-only' })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(archivedChapterCopies(diffKey)).toHaveLength(0)
  expect(api.update).not.toHaveBeenCalled()
})
it('accepted body evidence cannot archive independently edited title or summary', async () => {
  const key = chapterRecoveryKey('accepted-metadata', 'novel', 'b')!
  const before = { ...base, content: 'old', revision: 1 }
  const after = { ...base, content: 'new', revision: 2 }
  storeChapterEdits(key, { ...before, title: 'independent title', summary: 'independent summary' })
  acknowledgeAcceptedChapterBase(key, before, after, after)
  expect(archivedChapterCopies(key)).toHaveLength(0)
  api.read.mockResolvedValue(saved('b', 'new', 'novel', 2))
  mount({ userId: 'accepted-metadata', acceptedChanges: [{ chapterId: 'b', title: after.title, revision: 2, before: 'old', after: 'new' }] })
  fireEvent.click(screen.getByRole('button', { name: '打开B' }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(archivedChapterCopies(key)).toHaveLength(0)
})

it('acknowledges only the selected immutable slot across tabs and stores future edits separately', async () => {
  const key = chapterRecoveryKey('ack-other-tab', 'novel', 'b')!
  vi.resetModules()
  const first = await import('../../src/features/studio/lib/chapter-recovery')
  vi.resetModules()
  const second = await import('../../src/features/studio/lib/chapter-recovery')
  first.storeChapterEdits(key, { ...base, content: 'old base', revision: 1 })
  const old = first.listChapterCopies(key)[0]
  second.storeChapterEdits(key, { ...base, content: 'independent newer edit', revision: 2 })
  first.acknowledgeChapterCopies(key, [old])
  sessionStorage.clear()
  expect(second.pendingChapterCopies(key).map(copy => copy.edits.content)).toEqual(['independent newer edit'])
  expect(second.archivedChapterCopies(key).map(copy => copy.edits.content)).toEqual(['old base'])
  expect(second.listChapterCopies(key)).toHaveLength(2)
})

it('retains a draft if the persistent acknowledgement cannot be written', async () => {
  const key = chapterRecoveryKey('failed-ack-storage', 'novel', 'b')!
  vi.resetModules()
  const recovery = await import('../../src/features/studio/lib/chapter-recovery')
  recovery.storeChapterEdits(key, { ...base, content: 'retain me' })
  const draft = recovery.listChapterCopies(key)[0]
  const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable') })
  try {
    recovery.acknowledgeChapterCopies(key, [draft])
    expect(recovery.listChapterCopies(key)).toEqual([draft])
    expect(recovery.archivedChapterCopies(key)).toEqual([draft])
    expect(recovery.pendingChapterCopies(key)).toHaveLength(0)
  } finally { spy.mockRestore() }
  vi.resetModules()
  const reopened = await import('../../src/features/studio/lib/chapter-recovery')
  expect(reopened.listChapterCopies(key)).toEqual([draft])
  expect(reopened.pendingChapterCopies(key)).toEqual([draft])
})
it('reopens an acknowledged immutable copy in the same tab after reload before save', async () => {
  const key = chapterRecoveryKey('reopen-same-tab', 'novel', 'b')!
  vi.resetModules()
  const recovery = await import('../../src/features/studio/lib/chapter-recovery')
  recovery.storeChapterEdits(key, { ...base, content: 'local copy' })
  const copy = recovery.listChapterCopies(key)[0]
  recovery.acknowledgeChapterCopies(key, [copy])
  expect(recovery.pendingChapterCopies(key)).toHaveLength(0)
  recovery.reopenChapterCopy(key, copy)
  vi.resetModules()
  const reloaded = await import('../../src/features/studio/lib/chapter-recovery')
  expect(reloaded.pendingChapterCopies(key)).toEqual([copy])
  expect(reloaded.archivedChapterCopies(key)).toHaveLength(0)
})