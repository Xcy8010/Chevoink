// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useCallback, useRef, useState } from 'react'
import type { Chapter } from '../../shared/contracts/index.js'
import type { ChapterDraftState, ChapterPendingReview, SaveState } from '../../src/features/studio/types'
import { useChapterSnapshot } from '../../src/features/studio/components/use-chapter-snapshot'
import { buildChapterDraft } from '../../src/features/studio/lib/form-state'
import { afterEach, expect, it, vi } from 'vitest'
import { useChapterPersistence } from '../../src/features/studio/components/use-chapter-persistence'
import { flushDesktopSaves } from '../../src/lib/desktop-lifecycle'
import { recordAuthorChapterSave } from '../../src/features/studio/lib/manual-review'
import { chapterRecoveryKey, hasUnconfirmedChapter, listChapterCopies, novelChapterCopies, readChapterEdits, storeChapterEdits } from '../../src/features/studio/lib/chapter-recovery'
import { ApiClientError } from '../../src/app/api-client'

const api = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), read: vi.fn(), fence: vi.fn() }))
vi.mock('../../src/lib/desktop-app', () => ({ isWindowsDesktopApp: () => true }))
vi.mock('../../src/features/studio/api', () => ({ createChapterDraft: api.create, updateChapterDraft: api.update, getChapterContent: api.read, fenceChapterRevision: api.fence }))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers() })

const originalDraft = { id: 'chapter', title: 'Title', content: 'Body', summary: '', status: 'draft' as const, visibility: 'private' as const, orderIndex: 1, revision: 2, localOnly: false }
function fixture(overrides: Partial<Parameters<typeof useChapterPersistence>[0]> = {}) {
  const draft = { ...originalDraft }
  const options: Parameters<typeof useChapterPersistence>[0] = {
    activeNovelId: 'a', chapterDraft: draft, chapterDirty: false,
    chapterDraftStateRef: { current: draft }, pendingChapterReviewsRef: { current: [] }, selectedChapterIdStateRef: { current: draft.id },
    promptConfirmPendingChapterReview: vi.fn(), setChapterSaveState: vi.fn(), setChapterSaveMessage: vi.fn(),
    setChapters: vi.fn(), setSelectedTreeItemId: vi.fn(), setSelectedChapterId: vi.fn(), setChapterDraft: vi.fn(),
    setChapterDirty: vi.fn(), setChapterLastSavedAt: vi.fn(), setCurrentNovel: vi.fn(), syncStudioPayload: vi.fn(), ...overrides,
  }
  const hook = renderHook(({ novelId }) => useChapterPersistence({ ...options, activeNovelId: novelId }), { initialProps: { novelId: 'a' } })
  return { ...hook, options, draft }
}

it('does not write a late save response into a different novel', async () => {
  let finish!: (value: unknown) => void
  api.update.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const { result, options, rerender, draft } = fixture()
  let pending!: Promise<void>
  act(() => { pending = result.current('manual') })
  rerender({ novelId: 'b' })
  await act(async () => { finish({ ...draft, novelId: 'a', revision: 3 }); await pending })
  expect(options.setChapters).not.toHaveBeenCalled()
  expect(options.setCurrentNovel).not.toHaveBeenCalled()
  expect(options.setChapterDraft).not.toHaveBeenCalled()
  expect(options.syncStudioPayload).not.toHaveBeenCalled()
})

for (const late of [true, false]) it(`blocks clean B on close and novel change after a ${late ? 'late' : 'settled'} A failure, until A succeeds`, async () => {
  const userId = `volatile-${late}`, key = chapterRecoveryKey(userId, 'a', originalDraft.id)
  const dirty = { current: true }
  const { options, result, draft } = fixture({ userId, chapterDirtyStateRef: dirty })
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  expect(storeChapterEdits(key, draft)).toBe(false)
  let fail!: (error: Error) => void
  api.update.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  const saving = result.current('auto')
  const reject = async () => { fail(new Error('offline')); await saving }
  if (!late) await reject()
  options.chapterDraftStateRef.current = { ...draft, id: 'b', content: 'Other' }
  options.selectedChapterIdStateRef.current = 'b'
  dirty.current = false
  if (late) await reject()
  expect(await flushDesktopSaves()).toBe(false)
  await expect(result.current.flushForSwitch()).rejects.toThrow('Title')
  expect(readChapterEdits(key)?.content).toBe(draft.content)
  expect(api.update).toHaveBeenCalledTimes(1)
  options.chapterDraftStateRef.current = draft
  options.selectedChapterIdStateRef.current = draft.id
  dirty.current = true
  api.read.mockResolvedValueOnce({ ...draft, novelId: 'a', content: 'original before edit' })
  api.update.mockResolvedValueOnce({ ...draft, novelId: 'a', revision: 3, updatedAt: '2026-12-01T08:00:00Z' })
  await result.current('manual')
  expect(api.read).toHaveBeenCalledExactlyOnceWith('a', draft.id)
  expect(api.update).toHaveBeenCalledTimes(2)
  expect(readChapterEdits(key)).toBeUndefined()
  storage.mockRestore()
  await expect(result.current.flushForSwitch()).resolves.toBeUndefined()
  expect(await flushDesktopSaves()).toBe(true)
})

it.each<[string, Partial<Chapter> | null]>([
  ['offline', null], ['wrong novel', { novelId: 'other' }], ['wrong chapter', { id: 'other' }],
  ['older', { revision: 1 }], ['unchanged after edit', { revision: 2 }], ['skipped', { revision: 4 }],
  ['wrong body', { content: 'different' }], ['wrong visibility', { visibility: 'public' }],
])('protects a volatile chapter after leaving Studio on %s and reconciles a later read without replay', async (mode, mismatch) => {
  const userId = 'exit-' + mode, key = chapterRecoveryKey(userId, 'a', originalDraft.id)!
  const prior = { ...originalDraft, content: 'before' }
  const first = fixture({ userId, chapterDirtyStateRef: { current: true }, getSavedChapter: () => prior })
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
  expect(storeChapterEdits(key, first.draft)).toBe(false)
  const saved = { ...originalDraft, novelId: 'a', revision: 3, updatedAt: '2026-12-01T08:00:00Z' }
  if (mismatch) api.update.mockResolvedValueOnce({ ...saved, ...mismatch })
  else api.update.mockRejectedValueOnce(new Error('offline'))
  await first.result.current('auto')
  expect(first.options.setChapterDirty).not.toHaveBeenCalledWith(false)
  expect(first.options.syncStudioPayload).not.toHaveBeenCalled()
  first.unmount()
  expect(await flushDesktopSaves()).toBe(false)
  expect(readChapterEdits(key)?.content).toBe(originalDraft.content)
  storage.mockRestore()
  const other = fixture({ userId: 'different-user' })
  expect(await flushDesktopSaves()).toBe(false)
  expect(api.read).not.toHaveBeenCalled()
  other.unmount()
  fixture({ userId, chapterDirtyStateRef: { current: true }, getSavedChapter: () => prior })
  api.read.mockResolvedValueOnce(saved)
  expect(await flushDesktopSaves()).toBe(true)
  expect(api.read).toHaveBeenCalledExactlyOnceWith('a', originalDraft.id)
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(readChapterEdits(key)).toBeUndefined()
})

it('allows exit on a same-flush PATCH with normalized fields despite unavailable storage', async () => {
  const userId = 'exit-normalized', key = chapterRecoveryKey(userId, 'a', originalDraft.id)!
  const { options } = fixture({ userId, chapterDirtyStateRef: { current: true }, getSavedChapter: () => originalDraft })
  const draft = { ...originalDraft, title: '  第一章 新标题  ', summary: '  简介  ', content: 'a\r\nb' }
  options.chapterDraftStateRef.current = draft
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  expect(storeChapterEdits(key, draft)).toBe(false)
  api.update.mockResolvedValueOnce({ ...draft, title: '新标题', summary: '简介', content: 'a\nb',
    novelId: 'a', revision: 3, updatedAt: '2026-12-01T08:00:00Z' })
  expect(await flushDesktopSaves()).toBe(true)
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(readChapterEdits(key)).toBeUndefined()
})

it('only resolves a failed copy on the corresponding explicit choice or a fresh receipt', async () => {
  const { options, result, draft } = fixture()
  api.update.mockRejectedValueOnce(new Error('offline'))
  await result.current('auto')
  options.selectedChapterIdStateRef.current = 'b'
  result.current.resolveCopy('b', draft)
  result.current.resolveCopy(draft.id, { ...draft, content: 'other' })
  result.current.resolveCopy(draft.id, { ...draft, revision: 4 })
  expect(() => result.current.assertSettled()).toThrow('Title')
  result.current.resolveCopy(draft.id, draft)
  expect(await flushDesktopSaves()).toBe(true)
})

it('blocks both handshakes on unresolved recovery even though the synced chapter is clean', async () => {
  const { result } = fixture({ recoveryPending: true })
  await expect(result.current.flushForSwitch()).rejects.toThrow('恢复')
  expect(await flushDesktopSaves()).toBe(false)
  expect(api.update).not.toHaveBeenCalled()
})

it('preserves newer typing and advances only the saved revision', async () => {
  let finish!: (value: unknown) => void
  api.update.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const { result, options, draft } = fixture()
  let pending!: Promise<void>
  act(() => { pending = result.current('manual') })
  options.chapterDraftStateRef.current = { ...draft, content: 'New typing' }
  await act(async () => { finish({ ...draft, novelId: 'a', revision: 3, updatedAt: '2026-09-08T00:00:00Z', wordCount: 4 }); await pending })
  expect(options.setChapterDraft).toHaveBeenCalledWith({ ...draft, content: 'New typing', revision: 3 })
  expect(options.setChapterDirty).toHaveBeenCalledWith(true)
  expect(api.update).toHaveBeenCalledWith('a', 'chapter', expect.objectContaining({ expectedRevision: 2, content: 'Body' }))
})

it('serializes overlapping manual and automatic saves', async () => {
  let fail!: (error: Error) => void
  api.update.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
  const { result, options } = fixture()
  let first!: Promise<void>, second!: Promise<void>
  act(() => { first = result.current('manual'); second = result.current('auto') })
  expect(api.update).toHaveBeenCalledTimes(1)
  await act(async () => { fail(new Error('offline')); await Promise.all([first, second]) })
  expect(options.setChapterSaveState).toHaveBeenCalledWith('error')
  expect(options.setChapterDraft).not.toHaveBeenCalled()
})

it('rejects an empty draft without issuing a mutation', async () => {
  const { result, options } = fixture()
  options.chapterDraftStateRef.current = { ...options.chapterDraft!, title: ' ' }
  await act(async () => { await result.current('manual') })
  expect(api.update).not.toHaveBeenCalled()
  expect(options.setChapterSaveMessage).toHaveBeenCalledWith('章节标题和正文都不能为空。')
})

it('surfaces a failed save for the open chapter and silences a late error after changing chapters', async () => {
  const onSaveError = vi.fn()
  const { result, options, draft } = fixture({ onSaveError })
  api.update.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { await result.current('manual') })
  expect(onSaveError).toHaveBeenCalledExactlyOnceWith('offline')
  let fail!: (error: Error) => void
  api.update.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  let pending!: Promise<void>
  act(() => { pending = result.current('auto') })
  options.chapterDraftStateRef.current = { ...draft, id: 'other' }
  options.selectedChapterIdStateRef.current = 'other'
  await act(async () => { fail(new Error('late error')); await pending })
  expect(onSaveError).toHaveBeenCalledTimes(1)
})

it('skips absent drafts and keeps automatic empty saves silent', async () => {
  const { result, options, draft } = fixture()
  options.chapterDraftStateRef.current = null
  await act(async () => { await result.current('manual') })
  options.chapterDraftStateRef.current = { ...draft, content: ' ' }
  await act(async () => { await result.current('auto') })
  expect(api.update).not.toHaveBeenCalled()
  expect(options.setChapterSaveState).not.toHaveBeenCalled()
})

it('accepts a normal save and updates the owned cached payload', async () => {
  const { result, options, draft } = fixture()
  const saved = { ...draft, novelId: 'a', revision: 3, updatedAt: '2026-09-08T00:00:00Z', wordCount: 4 }
  api.update.mockResolvedValue(saved)
  await act(async () => { await result.current('manual') })
  expect(options.setChapterDirty).toHaveBeenCalledWith(false)
  expect(options.setChapterLastSavedAt).toHaveBeenCalledWith(saved.updatedAt)
  expect(options.syncStudioPayload).toHaveBeenCalledTimes(1)
  const update = vi.mocked(options.syncStudioPayload).mock.calls[0][0]
  expect(update(undefined)).toBeUndefined()
})

it('does not overwrite another chapter opened during the save', async () => {
  let finish!: (value: unknown) => void
  api.update.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const { result, options, draft } = fixture()
  let pending!: Promise<void>
  act(() => { pending = result.current('manual') })
  options.chapterDraftStateRef.current = { ...draft, id: 'other', content: 'Other chapter' }
  options.selectedChapterIdStateRef.current = 'other'
  await act(async () => { finish({ ...draft, novelId: 'a', revision: 3, updatedAt: '2026-09-08T00:00:00Z' }); await pending })
  expect(options.setChapterDraft).not.toHaveBeenCalled()
  expect(options.setSelectedChapterId).not.toHaveBeenCalled()
  expect(options.setChapterLastSavedAt).not.toHaveBeenCalled()
  expect(options.setChapters).toHaveBeenCalledTimes(1)
})

it('debounces automatic saving and cancels it on unmount', async () => {
  vi.useFakeTimers()
  api.update.mockResolvedValue({ ...originalDraft, novelId: 'a', revision: 3, updatedAt: '2026-09-08T00:00:00Z' })
  const first = fixture({ chapterDirty: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(799) })
  expect(api.update).not.toHaveBeenCalled()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(api.update).toHaveBeenCalledTimes(1)
  first.unmount()
  const second = fixture({ chapterDirty: true })
  second.unmount()
  await act(async () => { await vi.advanceTimersByTimeAsync(800) })
  expect(api.update).toHaveBeenCalledTimes(1)
})

it('delivers a confirmed author save with exact prior revision before cache sync, even while pending review', async () => {
  const draft = { id: 'chapter', title: 'Title', content: 'Body', summary: '', status: 'draft' as const, visibility: 'private' as const, orderIndex: 1, revision: 2, localOnly: false }
  const prior = { ...draft, content: 'Previous body' }
  const savedCallback = vi.fn()
  const cacheCallback = vi.fn(() => expect(savedCallback).toHaveBeenCalledTimes(1))
  const pending = recordAuthorChapterSave(undefined, { ...prior, content: 'Original body', revision: 1 }, prior)!
  const tracked = fixture({ onAuthorSaved: savedCallback, getSavedChapter: () => prior, syncSavedChapter: cacheCallback,
    pendingChapterReviewsRef: { current: [pending] } })
  tracked.options.chapterDraftStateRef.current = { ...draft, content: '' }
  const receipt = { ...draft, novelId: 'a', content: '', revision: 3, updatedAt: '2026-09-08T00:00:00Z' }
  api.update.mockResolvedValueOnce(receipt)
  await act(async () => { await tracked.result.current('auto') })
  expect(savedCallback).toHaveBeenCalledExactlyOnceWith({ ...draft, content: '' }, receipt, prior)
  expect(cacheCallback).toHaveBeenCalledOnce()
  expect(tracked.options.promptConfirmPendingChapterReview).not.toHaveBeenCalled()
  expect(api.update).toHaveBeenCalledWith('a', 'chapter', expect.objectContaining({ content: '', expectedRevision: 2 }))
})

it('does not publish a review receipt for failed or stale-owner saves', async () => {
  const onAuthorSaved = vi.fn()
  const { result, rerender, draft } = fixture({ onAuthorSaved })
  api.update.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { await result.current('auto') })
  expect(onAuthorSaved).not.toHaveBeenCalled()
  let finish!: (value: unknown) => void
  api.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  let pending!: Promise<void>
  act(() => { pending = result.current('manual') })
  rerender({ novelId: 'b' })
  await act(async () => { finish({ ...draft, novelId: 'a', revision: 3 }); await pending })
  expect(onAuthorSaved).not.toHaveBeenCalled()
})

it('cancels an undone edit before debounce, but keeps a manual revision check without recording a write', async () => {
  vi.useFakeTimers()
  const onAuthorSaved = vi.fn()
  const original = originalDraft
  const dirty = { current: true }
  const key = chapterRecoveryKey('undo', 'a', original.id)
  storeChapterEdits(key, original)
  const { options, result } = fixture({ userId: 'undo', getSavedChapter: () => original, chapterDirty: true, chapterDirtyStateRef: dirty, onAuthorSaved })
  await act(async () => { await vi.advanceTimersByTimeAsync(800) })
  expect(api.update).not.toHaveBeenCalled()
  expect(dirty.current).toBe(false)
  expect(readChapterEdits(key)).toBeUndefined()
  api.update.mockResolvedValueOnce({ ...original, novelId: 'a', updatedAt: '2026-12-01T08:00:00Z' })
  await act(async () => { await result.current('manual') })
  expect(api.update).toHaveBeenCalledExactlyOnceWith('a', 'chapter', { expectedRevision: 2 })
  expect(onAuthorSaved).not.toHaveBeenCalled()
  expect(options.setCurrentNovel).not.toHaveBeenCalled()
  expect(options.syncStudioPayload).not.toHaveBeenCalled()
})

it('sends only changed fields and keeps explicit empty, whitespace and same-length body changes', async () => {
  const original = { ...originalDraft, summary: 'original', content: 'A\r\nB' }
  const { options, result } = fixture({ getSavedChapter: () => original })
  for (const fields of [{ status: 'scheduled' as const }, { summary: '' }, { content: 'B\r\nA' }, { content: 'A\nB' }]) {
    options.chapterDraftStateRef.current = { ...original, ...fields }
    api.update.mockResolvedValueOnce({ ...original, novelId: 'a', ...fields, revision: 3, updatedAt: '2026-12-01T08:00:00Z' })
    await act(async () => { await result.current('auto') })
    expect(api.update).toHaveBeenLastCalledWith('a', 'chapter', { ...fields, expectedRevision: 2 })
  }
})

it('does not infer success from a local revert after losing the previous acknowledgement', async () => {
  const original = originalDraft
  const { options, result } = fixture({ getSavedChapter: () => original })
  options.chapterDraftStateRef.current = { ...original, content: 'sent, receipt unknown' }
  api.update.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('still offline'))
  await act(async () => { await result.current('auto') })
  options.chapterDraftStateRef.current = original
  await act(async () => { await result.current('auto') })
  expect(api.update).toHaveBeenCalledTimes(2)
  expect(api.update).toHaveBeenLastCalledWith('a', 'chapter', { expectedRevision: 2 })
  expect(options.setChapterDirty).not.toHaveBeenCalledWith(false)
})

const cachedA = { ...originalDraft, novelId: 'a', wordCount: 4, updatedAt: '2026-12-01T00:00:00Z' } as unknown as Chapter
const cachedB = { ...cachedA, id: 'other', content: 'Other' }
function linkedEditor(userId: string, initial = cachedA) {
  return renderHook(() => {
    const [snapshot, setSnapshot] = useState(initial)
    const [draft, setDraft] = useState<ChapterDraftState | null>(null)
    const [dirty, setDirty] = useState(false)
    const [, setState] = useState<SaveState>('idle')
    const [, setMessage] = useState(''), [, setAt] = useState<string | null>(null)
    const draftRef = useRef(draft), dirtyRef = useRef(dirty), selectedRef = useRef<string | null>(snapshot.id)
    draftRef.current = draft; dirtyRef.current = dirty; selectedRef.current = snapshot.id
    const resolver = useRef<ReturnType<typeof useChapterPersistence>['resolveCopy']>()
    const onCopyResolved = useCallback<ReturnType<typeof useChapterPersistence>['resolveCopy']>((id, edits, slot) => resolver.current?.(id, edits, slot), [])
    const choice = useChapterSnapshot({ data: snapshot, selectedChapterId: snapshot.id, novelId: 'a', userId, scope: 's', hydratedScope: 's',
      draftRef, dirtyRef, setDraft, setDirty, setSaveState: setState, setLastSavedAt: setAt, setSaveMessage: setMessage, onCopyResolved })
    const persist = useChapterPersistence({ activeNovelId: 'a', userId, scope: 's', chapterDraft: draft, chapterDirty: dirty,
      chapterDraftStateRef: draftRef, chapterDirtyStateRef: dirtyRef, selectedChapterIdStateRef: selectedRef,
      pendingChapterReviewsRef: useRef<ChapterPendingReview[]>([]), recoveryPending: Boolean(choice), syncSavedChapter: setSnapshot,
      getSavedChapter: id => snapshot.id === id ? buildChapterDraft(snapshot) : null,
      promptConfirmPendingChapterReview: vi.fn(), setChapterSaveState: setState, setChapterSaveMessage: setMessage,
      setChapters: vi.fn(), setSelectedTreeItemId: vi.fn(), setSelectedChapterId: vi.fn(), setChapterDraft: setDraft,
      setChapterDirty: setDirty, setChapterLastSavedAt: setAt, setCurrentNovel: vi.fn(), syncStudioPayload: vi.fn() })
    resolver.current = persist.resolveCopy
    return { persist, draft, dirty, choice, open: setSnapshot, edit: (value: ChapterDraftState) => {
      storeChapterEdits(chapterRecoveryKey(userId, 'a', value.id), value)
      setDraft(value);setDirty(true)
    } }
  })
}

for (const change of ['content', 'title', 'visibility', 'no-commit']) it('rechecks an offline undo after A → B → cached A and remount: ' + change, async () => {
  const userId = 'offline-undo-' + change, key = chapterRecoveryKey(userId, 'a', cachedA.id)!
  const edits = change === 'title' ? { title: 'Changed' } : change === 'visibility' ? { visibility: 'public' as const } : { content: 'Changed' }
  const server = change === 'no-commit' ? cachedA : { ...cachedA, ...edits, revision: 3 }
  const first = linkedEditor(userId)
  act(() => first.result.current.edit({ ...originalDraft, ...edits }))
  api.update.mockRejectedValueOnce(new Error('acknowledgement lost'))
  await act(async () => { await first.result.current.persist('auto') })
  act(() => first.result.current.edit(originalDraft))
  api.read.mockRejectedValueOnce(new Error('still offline'))
  await act(async () => { await first.result.current.persist('auto') })
  act(() => first.result.current.open(cachedB))
  expect(await flushDesktopSaves()).toBe(false)
  act(() => first.result.current.open(cachedA))
  expect(first.result.current.dirty).toBe(true)
  expect(listChapterCopies(key)).toMatchObject([{ unconfirmed: true, edits: { revision: 2, content: 'Body' } }])
  expect(hasUnconfirmedChapter('another-user', 'a')).toBe(false)
  expect(hasUnconfirmedChapter(userId, 'another-novel')).toBe(false)
  first.unmount()
  const second = linkedEditor(userId, cachedB)
  await expect(second.result.current.persist.flushForSwitch()).rejects.toThrow('未确认')
  expect(await flushDesktopSaves()).toBe(false)
  act(() => second.result.current.open(cachedA))
  expect(second.result.current.dirty).toBe(true)
  api.read.mockResolvedValueOnce(server)
  if (change === 'no-commit') api.fence.mockResolvedValueOnce({ ...cachedA, revision: 3 })
  await act(async () => { await second.result.current.persist('manual') })
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(api.read).toHaveBeenCalledTimes(2)
  if (change !== 'no-commit') {
    expect(api.fence).not.toHaveBeenCalled()
    expect(second.result.current.choice?.synced).toMatchObject({ ...edits, revision: 3 })
    expect(second.result.current.choice?.copies[0].edits).toMatchObject({ title: 'Title', visibility: 'private', content: 'Body' })
    expect(await flushDesktopSaves()).toBe(false)
    act(() => second.result.current.choice!.choose(null))
  } else {
    expect(api.fence).toHaveBeenCalledExactlyOnceWith('a', cachedA.id, 2)
    expect(second.result.current.choice).toBeNull()
    expect(listChapterCopies(key)).toHaveLength(0)
  }
  expect(await flushDesktopSaves()).toBe(true)
  await expect(second.result.current.persist.flushForSwitch()).resolves.toBeUndefined()
})

it.each(['unchanged', 'wrong-owner', 'wrong-chapter', 'changed', 'offline'])('retains an undo on an invalid recovery barrier receipt: %s', async failure => {
  const userId = 'barrier-' + failure
  const { result } = linkedEditor(userId)
  act(() => result.current.edit({ ...originalDraft, content: 'in flight' }))
  api.update.mockRejectedValueOnce(new Error('connection dropped'))
  await act(async () => { await result.current.persist('auto') })
  act(() => result.current.edit(originalDraft))
  api.read.mockResolvedValueOnce(cachedA)
  if (failure === 'offline') api.fence.mockRejectedValueOnce(new Error('offline'))
  else api.fence.mockResolvedValueOnce({ ...cachedA, revision: failure === 'unchanged' ? 2 : 3,
    novelId: failure === 'wrong-owner' ? 'another' : 'a', id: failure === 'wrong-chapter' ? 'another' : cachedA.id,
    content: failure === 'changed' ? 'in flight' : cachedA.content })
  await act(async () => { await result.current.persist('manual') })
  expect(result.current.dirty).toBe(true)
  expect(hasUnconfirmedChapter(userId, 'a')).toBe(true)
  expect(result.current.draft?.content).toBe('Body')
  expect(() => result.current.persist.assertSettled()).toThrow()
})

it('reconciles an older PATCH winning the lock after a matching GET, without replaying the old text', async () => {
  const userId = 'barrier-lock', { result } = linkedEditor(userId)
  act(() => result.current.edit({ ...originalDraft, content: 'late commit' }))
  api.update.mockRejectedValueOnce(new Error('connection dropped'))
  await act(async () => { await result.current.persist('auto') })
  act(() => result.current.edit(originalDraft))
  api.read.mockResolvedValueOnce(cachedA).mockResolvedValueOnce({ ...cachedA, revision: 3, content: 'late commit' })
  api.fence.mockRejectedValueOnce(new ApiClientError('冲突', 409, undefined, 'CHAPTER_REVISION_CONFLICT'))
  await act(async () => { await result.current.persist('manual') })
  expect(api.fence).toHaveBeenCalledExactlyOnceWith('a', cachedA.id, 2)
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(result.current.choice?.synced.content).toBe('late commit')
  expect(result.current.choice?.copies[0].edits.content).toBe('Body')
  expect(await flushDesktopSaves()).toBe(false)
})

it('recognizes an already advanced matching revision after remount without issuing a fence or an edit', async () => {
  const userId = 'already-committed'
  const first = linkedEditor(userId)
  act(() => first.result.current.edit({ ...originalDraft, content: 'committed' }))
  api.update.mockRejectedValueOnce(new Error('lost acknowledgement'))
  await act(async () => { await first.result.current.persist('auto') })
  first.unmount()
  const newer = { ...cachedA, revision: 3, content: 'committed' }
  const { result } = linkedEditor(userId, newer)
  api.read.mockResolvedValueOnce(newer)
  await act(async () => { await result.current.persist('manual') })
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(api.fence).not.toHaveBeenCalled()
  expect(hasUnconfirmedChapter(userId, 'a')).toBe(false)
  expect(await flushDesktopSaves()).toBe(true)
})

it('blocks local-only acknowledgement during a save and preserves edits made while the barrier is pending', async () => {
  const userId = 'barrier-pending'
  const { result } = linkedEditor(userId)
  act(() => result.current.edit({ ...originalDraft, content: 'sent' }))
  api.update.mockRejectedValueOnce(new Error('lost acknowledgement'))
  await act(async () => { await result.current.persist('auto') })
  act(() => result.current.edit(originalDraft))
  api.read.mockResolvedValueOnce(cachedA)
  let finish!: (chapter: Chapter) => void
  api.fence.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  let barrier!: Promise<void>
  await act(async () => { barrier = result.current.persist('manual'); await Promise.resolve() })
  expect(result.current.persist.keepLocal(novelChapterCopies(userId, 'a')[0])).toBe(false)
  act(() => result.current.edit({ ...originalDraft, content: 'after undo' }))
  await act(async () => { finish({ ...cachedA, revision: 3 }); await barrier })
  expect(result.current.draft).toMatchObject({ content: 'after undo', revision: 3 })
  expect(result.current.dirty).toBe(true)
  expect(novelChapterCopies(userId, 'a')).toMatchObject([{ copy: { edits: { content: 'after undo' } } }])
})

it('rebases the same volatile slot after an explicit conflict choice and clears it only on v4 success', async () => {
  const userId = 'quota-conflict', { result } = linkedEditor(userId)
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
  act(() => result.current.edit({ ...originalDraft, content: 'choose local' }))
  api.update.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { await result.current.persist('auto') })
  act(() => result.current.open(cachedB))
  const newer = { ...cachedA, revision: 3, content: 'other change' }
  act(() => result.current.open(newer))
  const choice = result.current.choice!
  act(() => choice.choose(choice.copies[0]))
  expect(novelChapterCopies(userId, 'a')[0]).toMatchObject({ copy: { slot: choice.copies[0].slot, edits: { revision: 3, content: 'choose local' } } })
  api.read.mockResolvedValueOnce(newer)
  api.update.mockResolvedValueOnce({ ...newer, revision: 4, content: 'choose local' })
  await act(async () => { await result.current.persist('manual') })
  expect(api.update).toHaveBeenLastCalledWith('a', cachedA.id, { expectedRevision: 3, content: 'choose local' })
  expect(novelChapterCopies(userId, 'a')).toEqual([])
  expect(await flushDesktopSaves()).toBe(true)
  await expect(result.current.persist.flushForSwitch()).resolves.toBeUndefined()
  storage.mockRestore()
})

it('keeps a failed A copy recoverable after switching to B and releasing only A by explicit choice', async () => {
  const userId = 'orphan-in-b', { result } = linkedEditor(userId)
  act(() => result.current.edit({ ...originalDraft, content: 'offline text' }))
  api.update.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { await result.current.persist('auto') })
  act(() => result.current.open(cachedB))
  const entry = novelChapterCopies(userId, 'a')[0]
  expect(await flushDesktopSaves()).toBe(false)
  expect(result.current.persist.keepLocal({ ...entry, chapterId: cachedB.id })).toBe(false)
  expect(result.current.persist.keepLocal(entry)).toBe(true)
  expect(result.current.draft?.id).toBe(cachedB.id)
  expect(await flushDesktopSaves()).toBe(true)
  await expect(result.current.persist.flushForSwitch()).resolves.toBeUndefined()
  expect(novelChapterCopies(userId, 'a')).toMatchObject([{ kept: true, copy: { edits: { content: 'offline text' } } }])
  expect(api.update).toHaveBeenCalledTimes(1)
})

it('does not apply a late verification read to a newer local edit', async () => {
  const userId = 'verification-race', { result } = linkedEditor(userId)
  act(() => result.current.edit({ ...originalDraft, content: 'sent' }))
  api.update.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { await result.current.persist('auto') })
  let finish!: (value: Chapter) => void
  api.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  let pending!: Promise<void>
  act(() => { pending = result.current.persist('manual') })
  act(() => result.current.edit({ ...originalDraft, content: 'newer input' }))
  await act(async () => { finish(cachedA);await pending })
  expect(result.current.draft?.content).toBe('newer input')
  expect(result.current.dirty).toBe(true)
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(hasUnconfirmedChapter(userId, 'a')).toBe(true)
  api.read.mockResolvedValueOnce(cachedA)
  api.update.mockResolvedValueOnce({ ...cachedA, content: 'newer input', revision: 3 })
  await act(async () => { await result.current.persist('manual') })
  expect(api.update).toHaveBeenLastCalledWith('a', 'chapter', { expectedRevision: 2, content: 'newer input' })
  expect(hasUnconfirmedChapter(userId, 'a')).toBe(false)
})

it.each(['same', 'other', 'back', 'conflict', 'independent', 'kept-elsewhere'])('settles only the failed slot or its confirmed replacement: %s', async mode => {
  const userId = 'replace-failed-' + mode
  const { result } = linkedEditor(userId)
  act(() => result.current.edit({ ...originalDraft, content: 'offline' }))
  api.update.mockRejectedValueOnce(new Error('lost'))
  await act(async () => { await result.current.persist('manual') })
  const [initial] = novelChapterCopies(userId, 'a')
  if (mode !== 'kept-elsewhere') {
    act(() => result.current.edit({ ...originalDraft, content: 'second' }))
    act(() => result.current.edit({ ...originalDraft, content: 'newest' }))
    expect(result.current.persist.keepLocal(initial)).toBe(false)
  }
  if (mode !== 'same') act(() => result.current.open(cachedB))
  if (mode === 'back' || mode === 'conflict') {
    act(() => result.current.open(mode === 'back' ? cachedA : { ...cachedA, content: 'remote', revision: 3 }))
    if (mode === 'conflict') {
      const choice = result.current.choice!
      act(() => choice.choose(choice.copies[0]))
    }
  }
  expect(result.current.persist.chapterState(cachedA.id).failed).toBe(true)
  const [current] = novelChapterCopies(userId, 'a')
  if (mode === 'independent' || mode === 'kept-elsewhere') {
    vi.resetModules()
    const tab = await import('../../src/features/studio/lib/chapter-recovery')
    if (mode === 'independent') {
      tab.storeChapterEdits(current.key, { ...originalDraft, content: 'another writer' })
      tab.markChapterUnconfirmed(current.key)
    } else expect(tab.keepLocalChapterCopy(current.key, current.copy)).toBe(true)
  }
  if (mode !== 'kept-elsewhere') act(() => { expect(result.current.persist.keepLocal(current)).toBe(true) })
  expect(result.current.persist.chapterState(cachedA.id).failed).toBe(false)
  expect(await flushDesktopSaves()).toBe(mode !== 'independent')
  if (mode === 'independent') {
    await expect(result.current.persist.flushForSwitch()).rejects.toThrow('未确认')
    expect(novelChapterCopies(userId, 'a').find(item => !item.kept)?.copy.edits.content).toBe('another writer')
  } else {
    await expect(result.current.persist.flushForSwitch()).resolves.toBeUndefined()
    expect(novelChapterCopies(userId, 'a')).toMatchObject([{ kept: true, copy: { edits: { content: mode === 'kept-elsewhere' ? 'offline' : 'newest' } } }])
  }
  expect(api.update).toHaveBeenCalledTimes(1)
})

it.each(['missing', 'unrelated-version', 'wrong-body', 'quota'])('never mistakes %s for an explicit local resolution of a failed save', async mode => {
  const userId = 'invalid-replacement-' + mode, { result } = linkedEditor(userId)
  act(() => result.current.edit({ ...originalDraft, content: 'offline' }))
  api.update.mockRejectedValueOnce(new Error('lost'))
  await act(async () => { await result.current.persist('manual') })
  const [failed] = novelChapterCopies(userId, 'a')
  act(() => result.current.open(cachedB))
  if (mode === 'missing') localStorage.removeItem(failed.copy.slot)
  if (mode === 'unrelated-version') {
    storeChapterEdits(failed.key, { ...originalDraft, revision: 6 })
    expect(result.current.persist.keepLocal(novelChapterCopies(userId, 'a')[0])).toBe(true)
  }
  if (mode === 'wrong-body') {
    localStorage.setItem(failed.copy.slot, JSON.stringify({ time: failed.copy.time, edits: originalDraft }))
    localStorage.setItem(failed.copy.slot + ':local-only', '1')
    localStorage.setItem(failed.copy.slot + ':acknowledged', '1')
  }
  if (mode === 'quota') {
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(result.current.persist.keepLocal(failed)).toBe(false)
    storage.mockRestore()
  }
  expect(result.current.persist.chapterState(cachedA.id).failed).toBe(true)
  expect(await flushDesktopSaves()).toBe(false)
  await expect(result.current.persist.flushForSwitch()).rejects.toThrow('Title')
})

it('does not redirect a stale debounce to another draft or save twice after a blur flush', async () => {
  vi.useFakeTimers()
  const dirty = { current: true }
  const { result, options, draft } = fixture({ chapterDirty: true, chapterDirtyStateRef: dirty })
  api.update.mockResolvedValueOnce({ ...draft, novelId: 'a', revision: 3, updatedAt: '2026-12-01T08:00:00Z' })
  await act(async () => { await result.current('auto'); await vi.advanceTimersByTimeAsync(800) })
  expect(dirty.current).toBe(false)
  const second = fixture({ chapterDirty: true })
  second.options.chapterDraftStateRef.current = { ...draft, id: 'another' }
  await act(async () => { await vi.advanceTimersByTimeAsync(800) })
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(options.chapterDraftStateRef.current?.revision).toBe(3)
})

it.each(['revision', 'chapter'])('never diffs from a mismatched %s', async mismatch => {
  const original = originalDraft
  const { result } = fixture({ getSavedChapter: () => ({ ...original, ...(mismatch === 'revision' ? { revision: 1 } : { id: 'other' }) }) })
  api.update.mockResolvedValueOnce({ ...original, novelId: 'a', revision: 3, updatedAt: '2026-12-01T08:00:00Z' })
  await act(async () => { await result.current('auto') })
  expect(api.update).toHaveBeenCalledExactlyOnceWith('a', 'chapter', {
    title: 'Title', content: 'Body', summary: '', status: 'draft', visibility: 'private', expectedRevision: 2,
  })
})

it('does not swallow B autosave behind a slow A or reselect A when its response arrives last', async () => {
  let finish!: (saved: unknown) => void
  const { result, options, draft } = fixture()
  const second = { ...draft, id: 'second', content: 'body B' }
  api.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ ...second, novelId: 'a', revision: 3, updatedAt: '2026-12-01T08:00:02Z' })
  let saving!: Promise<void>
  act(() => { saving = result.current('auto') })
  options.chapterDraftStateRef.current = second
  options.selectedChapterIdStateRef.current = second.id
  await act(async () => { await Promise.all([result.current('auto'), result.current('manual')]) })
  expect(api.update.mock.calls.map(call => call[1])).toEqual([draft.id, second.id])
  await act(async () => { finish({ ...draft, novelId: 'a', revision: 3, updatedAt: '2026-12-01T08:00:01Z' }); await saving })
  expect(options.setSelectedChapterId).toHaveBeenCalledExactlyOnceWith(second.id)
  expect(options.setChapterDraft).toHaveBeenCalledExactlyOnceWith({ ...second, revision: 3 })
  expect(options.setChapters).toHaveBeenCalledTimes(2)
})

it('never replaces a newer same-chapter snapshot or its recovery copy with a late success', async () => {
  let finish!: (saved: unknown) => void
  const syncSavedChapter = vi.fn(), onAuthorSaved = vi.fn()
  const original = originalDraft
  let cached = { ...original, content: 'previous' }
  const { result, options, draft } = fixture({ userId: 'late', getSavedChapter: () => cached, syncSavedChapter, onAuthorSaved })
  const key = chapterRecoveryKey('late', 'a', original.id)
  storeChapterEdits(key, draft)
  api.update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  let saving!: Promise<void>
  act(() => { saving = result.current('manual') })
  cached = { ...draft, revision: 4, content: 'new remote' }
  await act(async () => { finish({ ...draft, novelId: 'a', revision: 3 }); await saving })
  expect(syncSavedChapter).not.toHaveBeenCalled()
  expect(onAuthorSaved).not.toHaveBeenCalled()
  expect(options.setChapterDraft).not.toHaveBeenCalled()
  expect(options.syncStudioPayload).not.toHaveBeenCalled()
  expect(readChapterEdits(key)?.content).toBe(draft.content)
  storeChapterEdits(key, null)
})
