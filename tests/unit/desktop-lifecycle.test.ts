// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { isMobileClientPlatform, isWindowsDesktopApp } from '../../src/lib/desktop-app'
import { flushDesktopSaves, registerDesktopSave, setupDesktopLifecycle } from '../../src/lib/desktop-lifecycle'
import { chapterRecoveryKey, currentChapterCopy, keepLocalChapterCopy, listChapterCopies, retireChapterCopy,
  storeChapterEdits, viewSyncedChapter } from '../../src/features/studio/lib/chapter-recovery'
import { getSessionToken, setSessionToken } from '../../src/lib/auth-token'

afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })
const desktop = () => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0 ChevoinkDesktop/1.0.0')
const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
const draft = { title: 'Synthetic', content: 'offline', summary: '', revision: 2, status: 'draft' as const, visibility: 'private' as const }

it('distinguishes the shell from Android and does not classify a narrow PC as a phone', () => {
  desktop()
  expect(isWindowsDesktopApp()).toBe(true)
  expect(isMobileClientPlatform()).toBe(false)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.6')
  expect(isWindowsDesktopApp()).toBe(false)
  expect(isMobileClientPlatform()).toBe(true)
})
it('Windows stops Bearer persistence without deleting drafts or prematurely deleting old tokens on read', () => {
  desktop()
  localStorage.setItem('chevoink-session-token', 'old-token')
  localStorage.setItem('task-draft', '123')
  expect(getSessionToken()).toBeNull()
  expect(localStorage.getItem('chevoink-session-token')).toBe('old-token')
  setSessionToken('authenticated-new-token')
  expect(localStorage.getItem('chevoink-session-token')).toBeNull()
  expect(localStorage.getItem('task-draft')).toBe('123')
})
it('Web and Android retain the existing token compatibility behavior', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.6')
  setSessionToken('token')
  expect(getSessionToken()).toBe('token')
})
it('acknowledges only after every editor has persisted', async () => {
  desktop()
  const first = registerDesktopSave(async () => true)
  const second = registerDesktopSave(async () => false)
  expect(await flushDesktopSaves()).toBe(false)
  second()
  expect(await flushDesktopSaves()).toBe(true)
  first()
})
it('allows an idle desktop page to close without inventing pending work', async () => {
  desktop()
  expect(await flushDesktopSaves()).toBe(true)
})

it('reports only safety to the shared close/update handshake across shelved chapters, novels and accounts', async () => {
  desktop()
  setupDesktopLifecycle()
  const report = async (saved: boolean) => {
    const nonce = crypto.randomUUID()
    invoke.mockClear()
    window.dispatchEvent(new CustomEvent('chevoink:desktop-save', { detail: { nonce } }))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith('desktop_report_state', { report: { nonce, saved, recording: false } }))
  }
  const a = chapterRecoveryKey('first', 'one', 'A')!
  const b = chapterRecoveryKey('first', 'two', 'A')!
  const c = chapterRecoveryKey('second', 'one', 'A')!
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
  for (const key of [a, b, c]) expect(storeChapterEdits(key, draft)).toBe(false)
  const shelved = currentChapterCopy(a)!
  viewSyncedChapter(a, [shelved])
  expect(currentChapterCopy(a)).toBeUndefined()
  await report(false)
  storage.mockRestore()
  expect(retireChapterCopy(c, currentChapterCopy(c)!)).toBe(true)
  expect(storeChapterEdits(b, draft)).toBe(true)
  await report(false)
  expect(keepLocalChapterCopy(a, { ...shelved, edits: { ...draft, revision: 3 } })).toBe(false)
  await report(false)
  expect(keepLocalChapterCopy(a, shelved)).toBe(true)
  expect(listChapterCopies(a)).toMatchObject([{ edits: draft }])
  await report(true)
})

it.each(['Android ChevoinkApp/1.0.6', 'Mozilla/5.0'])('keeps browser unload protection independent of desktop checks on %s', async agent => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const key = chapterRecoveryKey('web', 'one', 'A')!
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  expect(storeChapterEdits(key, draft)).toBe(false)
  expect(await flushDesktopSaves()).toBe(true)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  expect(retireChapterCopy(key, currentChapterCopy(key)!)).toBe(true)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
})
it('save exceptions and scope changes fail closed', async () => {
  desktop()
  const remove = registerDesktopSave(() => { throw new Error('offline') })
  expect(await flushDesktopSaves()).toBe(false)
  remove()
  const changed = registerDesktopSave(() => { changed(); return true })
  expect(await flushDesktopSaves()).toBe(false)
})

it('fails closed on a broken final check and replaces it on module reinitialization', async () => {
  desktop()
  vi.resetModules()
  const lifecycle = await import('../../src/lib/desktop-lifecycle')
  lifecycle.setDesktopChapterExitCheck(() => { throw new Error('check failed') })
  expect(await lifecycle.flushDesktopSaves()).toBe(false)
  lifecycle.setDesktopChapterExitCheck(() => true)
  expect(await lifecycle.flushDesktopSaves()).toBe(true)
})

it.each(['input', 'beforeinput', 'compositionstart', 'change'])('does not close over %s arriving during persistence', async (type) => {
  desktop()
  const remove = registerDesktopSave(async () => {
    document.dispatchEvent(new Event(type))
    return true
  })
  expect(await flushDesktopSaves()).toBe(false)
  remove()
  expect(await flushDesktopSaves()).toBe(true)
})

it('does not blur or flush inputs on Web/Android', async () => {
  const input = document.createElement('input')
  document.body.appendChild(input)
  input.focus()
  expect(await flushDesktopSaves()).toBe(true)
  expect(document.activeElement).toBe(input)
  input.remove()
})

it('releases change listeners when a save never settles', async () => {
  desktop()
  vi.useFakeTimers()
  const removed = vi.spyOn(document, 'removeEventListener')
  const unregister = registerDesktopSave(() => new Promise<boolean>(() => {}))
  try {
    const result = flushDesktopSaves()
    await vi.advanceTimersByTimeAsync(7600)
    expect(await result).toBe(false)
    expect(removed).toHaveBeenCalledWith('input', expect.any(Function), true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { unregister(); vi.useRealTimers() }
})
