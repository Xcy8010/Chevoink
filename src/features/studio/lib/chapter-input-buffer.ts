/** A chapter can have a desktop and a mobile editor mounted at once. Input
 * stays local until its debounce or IME composition ends. */
const waiting = new Map<string, Set<() => void>>()
const readers = new Map<string, Set<() => boolean>>()

export function watchChapterBuffer(key: string, hasInput: () => boolean) {
  const entries = readers.get(key) ?? new Set()
  readers.set(key, entries)
  entries.add(hasInput)
  return () => {
    entries.delete(hasInput)
    if (!entries.size) readers.delete(key)
    chapterBufferSettled(key)
  }
}

export function hasChapterBuffer(key?: string) {
  return !!key && [...(readers.get(key) ?? [])].some(read => read())
}

/** Called only after a local flush or a cancelled composition. */
export function chapterBufferSettled(key?: string) {
  if (!key || !waiting.has(key) || hasChapterBuffer(key)) return
  const listeners = waiting.get(key)
  waiting.delete(key)
  listeners?.forEach(notify => notify())
}

export function afterChapterBuffer(key: string, notify: () => void) {
  const listeners = waiting.get(key) ?? new Set()
  waiting.set(key, listeners)
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
    if (!listeners.size && waiting.get(key) === listeners) waiting.delete(key)
  }
}
