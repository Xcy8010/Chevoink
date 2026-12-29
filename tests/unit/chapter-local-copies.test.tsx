// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ChapterLocalCopies from '../../src/features/studio/components/ChapterLocalCopies'
import { adoptChapterCopy, chapterCopyWriting, chapterRecoveryKey, currentChapterCopy, hasUnconfirmedChapter, keepLocalChapterCopy,
  listChapterCopies, markChapterUnconfirmed, novelChapterCopies, retireChapterCopy, storeChapterEdits } from '../../src/features/studio/lib/chapter-recovery'
import * as delivery from '../../src/features/studio/lib/export-download'

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const draft = { title: '离线草稿', content: '合成正文', summary: '合成简介', revision: 2, status: 'draft' as const, visibility: 'private' as const }
function pending(user: string, chapter = 'A') {
  const key = chapterRecoveryKey(user, 'novel', chapter)!
  storeChapterEdits(key, draft)
  markChapterUnconfirmed(key)
  return key
}

it('offers review and export without assuming a missing catalog entry was deleted, and retains the selected local copy', async () => {
  const key = pending('shelf')
  const download = vi.spyOn(delivery, 'triggerBlobDownload').mockImplementation(() => {})
  const editor = vi.fn()
  const view = render(<ChapterLocalCopies userId="shelf" novelId="novel" mobile={false} chapters={[]}
    keep={entry => keepLocalChapterCopy(entry.key, entry.copy)} openEditor={editor}/>)
  fireEvent.click(screen.getByRole('button', { name: '核对本机草稿' }))
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: '本地副本全文' }).value).toBe('离线草稿\n\n合成简介\n\n合成正文')
  expect(screen.queryByRole('button', { name: '返回章节核对' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '导出 Markdown' }))
  expect(download).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/\.md$/))
  fireEvent.click(screen.getByRole('button', { name: '仅保留本地副本' }))
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(hasUnconfirmedChapter('shelf', 'novel')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '仅保留本地副本' }))
  fireEvent.click(screen.getByRole('button', { name: '确认仅保留本地' }))
  expect(screen.getByText(/云端结果未确认/)).toBeTruthy()
  expect(editor).not.toHaveBeenCalled()
  expect(listChapterCopies(key)).toMatchObject([{ edits: draft }])
  view.unmount()
  sessionStorage.clear()
  vi.resetModules()
  const fresh = await import('../../src/features/studio/lib/chapter-recovery')
  expect(fresh.hasUnconfirmedChapter('shelf', 'novel')).toBe(false)
  expect(fresh.novelChapterCopies('shelf', 'novel')).toMatchObject([{ kept: true, copy: { edits: draft } }])
  expect(fresh.novelChapterCopies('other', 'novel')).toEqual([])
  expect(fresh.novelChapterCopies('shelf', 'other')).toEqual([])
})

it('does not dismiss a replacement made during confirmation or another chapter, account or tab', async () => {
  const key = pending('owner')
  pending('owner', 'B')
  pending('other')
  const [before] = novelChapterCopies('owner', 'novel', 'A')
  storeChapterEdits(key, { ...draft, content: 'new local input' })
  expect(keepLocalChapterCopy(key, before.copy)).toBe(false)
  vi.resetModules()
  const tab = await import('../../src/features/studio/lib/chapter-recovery')
  tab.storeChapterEdits(key, draft)
  tab.markChapterUnconfirmed(key)
  const active = currentChapterCopy(key)!
  expect(keepLocalChapterCopy(key, active)).toBe(true)
  expect(novelChapterCopies('owner', 'novel', 'A').filter(item => !item.kept)).toMatchObject([{ copy: { edits: draft } }])
  expect(novelChapterCopies('owner', 'novel', 'B')).toMatchObject([{ kept: false }])
  expect(hasUnconfirmedChapter('other', 'novel')).toBe(true)
})

it('never lets a stale adopt replace newer volatile input, or a failed local-only archive release its lock', () => {
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  const key = pending('volatile')
  const previous = currentChapterCopy(key)!
  storeChapterEdits(key, { ...draft, content: 'new input' })
  const newer = currentChapterCopy(key)!
  expect(adoptChapterCopy(key, previous)).toBe(false)
  expect(currentChapterCopy(key)?.slot).toBe(newer.slot)
  expect(keepLocalChapterCopy(key, newer)).toBe(false)
  expect(hasUnconfirmedChapter('volatile', 'novel')).toBe(true)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  storage.mockRestore()
  expect(keepLocalChapterCopy(key, newer)).toBe(true)
  expect(hasUnconfirmedChapter('volatile', 'novel')).toBe(false)
  expect(listChapterCopies(key)).toMatchObject([{ edits: { content: 'new input' } }])
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  retireChapterCopy(key, newer)
})

it.each(['success', 'failed', 'closed'])('hides a live browser writer until the actual lock releases: %s', async mode => {
  const user = 'live-' + mode
  const key = chapterRecoveryKey(user, 'novel', 'A')!
  let tail: Promise<void> = Promise.resolve()
  let released!: () => void
  const closed = new Promise<void>(resolve => { released = resolve })
  vi.stubGlobal('navigator', { locks: { request: (_token: string, run: () => Promise<void> | void) => {
    const before = tail
    const work = before.then(run)
    tail = mode === 'closed' ? Promise.race([work, closed]) : work
    return work
  } } })
  storeChapterEdits(key, draft)
  const finish = markChapterUnconfirmed(key)!
  const [active] = novelChapterCopies(user, 'novel')
  render(<ChapterLocalCopies userId={user} novelId="novel" mobile={false} chapters={[]}
    keep={entry => keepLocalChapterCopy(entry.key, entry.copy)} openEditor={vi.fn()} />)
  expect(screen.queryByRole('button')).toBeNull()
  expect(keepLocalChapterCopy(key, active.copy)).toBe(false)
  expect(hasUnconfirmedChapter(user, 'novel')).toBe(true)
  await act(async () => {
    if (mode === 'success') storeChapterEdits(key, null)
    else if (mode === 'failed') finish()
    else released()
    await tail
  })
  if (mode === 'success') {
    expect(screen.queryByRole('button')).toBeNull()
    expect(novelChapterCopies(user, 'novel')).toEqual([])
  } else {
    expect(await screen.findByRole('button', { name: '核对本机草稿' })).toBeTruthy()
    expect(hasUnconfirmedChapter(user, 'novel')).toBe(true)
    expect(keepLocalChapterCopy(key, active.copy)).toBe(true)
    finish()
  }
})

it.each(['absent', 'denied', 'thrown'])('preserves an explicitly kept copy through a late receipt with %s Web Locks', async mode => {
  const user = 'fallback-' + mode
  vi.stubGlobal('navigator', { locks: mode === 'absent' ? undefined : { request: () => {
    if (mode === 'thrown') throw new Error('unsupported')
    return Promise.reject(new Error('denied'))
  } } })
  const key = chapterRecoveryKey(user, 'novel', 'A')!
  storeChapterEdits(key, draft)
  const finish = markChapterUnconfirmed(key)!
  const [copy] = listChapterCopies(key)
  if (mode === 'denied') {
    expect(chapterCopyWriting(copy.slot)).toBe(true)
    await Promise.resolve()
  }
  finish()
  vi.resetModules()
  const tab = await import('../../src/features/studio/lib/chapter-recovery')
  expect(tab.keepLocalChapterCopy(key, copy)).toBe(true)
  storeChapterEdits(key, null)
  expect(tab.novelChapterCopies(user, 'novel')).toMatchObject([{ kept: true, copy: { edits: draft } }])
  expect(currentChapterCopy(key)).toBeUndefined()
})

it('keeps a foreign writer draft reviewable across pageshow when the observer lock throws synchronously', () => {
  const user = 'foreign-writer-closed'
  const key = pending(user)
  const [copy] = listChapterCopies(key)
  const token = 'chevoink:chapter-write:foreign:1'
  localStorage.setItem(copy.slot + ':writing', token)
  vi.stubGlobal('navigator', { locks: { request: () => { throw new Error('unsupported observer') } } })
  render(<ChapterLocalCopies userId={user} novelId="novel" mobile={false} chapters={[]}
    keep={entry => keepLocalChapterCopy(entry.key, entry.copy)} openEditor={vi.fn()} />)
  for (let visit = 0; visit < 2; visit++) {
    act(() => { window.dispatchEvent(new Event('pageshow')) })
    expect(screen.getByRole('button', { name: '核对本机草稿' })).toBeTruthy()
    expect(hasUnconfirmedChapter(user, 'novel')).toBe(true)
    expect(localStorage.getItem(copy.slot + ':writing')).toBe(token)
  }
  fireEvent.click(screen.getByRole('button', { name: '核对本机草稿' }))
  fireEvent.click(screen.getByRole('button', { name: '仅保留本地副本' }))
  fireEvent.click(screen.getByRole('button', { name: '确认仅保留本地' }))
  expect(novelChapterCopies(user, 'novel')).toMatchObject([{ kept: true, copy: { edits: draft } }])
})

it('keeps the inline recovery trigger out of unrelated mobile surfaces', () => {
  pending('navigation')
  const panel = (showTrigger: boolean) => <ChapterLocalCopies userId="navigation" novelId="novel" mobile showTrigger={showTrigger}
    chapters={[]} keep={vi.fn()} openEditor={vi.fn()} />
  const view = render(panel(false))
  expect(screen.queryByRole('button')).toBeNull()
  view.rerender(panel(true))
  expect(screen.getByRole('button', { name: '核对本机草稿' }).className).not.toContain('fixed')
  view.rerender(panel(false))
  expect(screen.queryByRole('button')).toBeNull()
})
