import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readDraftFile, removeDraftFile, storeDraftFile } from '@/features/ink-assistant/thread/draft-files'

const scope = JSON.stringify(['author', 'device', 7])
const file = new File(['private text'], '封面.png', { type: 'image/png', lastModified: 123 })
type Row = { createdAt: number; iv: Uint8Array; cipher: ArrayBuffer }
const rows = new Map<string, Row>()
const makeKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
let key: CryptoKey
let abort: boolean

// Only the IndexedDB request/commit boundary is simulated. Use real File, Blob and WebCrypto.
function transaction() {
  const pending = new Map(rows)
  const expired = { result: [] as string[], onsuccess: () => {} }
  const tx = {
    error: new Error('quota'),
    onabort: () => {},
    oncomplete: () => {},
    objectStore: () => ({
      index: () => ({
        getAllKeys(before: number) {
          for (const [id, row] of pending) if (row.createdAt < before) expired.result.push(id)
          return expired
        },
      }),
      get: (id: string) => ({ result: pending.get(id) }),
      add: (row: Row, id: string) => {
        pending.set(id, structuredClone(row))
        return { result: id }
      },
      delete(id: string) {
        pending.delete(id)
        return { result: undefined }
      },
    }),
  }
  queueMicrotask(() => {
    if (abort) return tx.onabort()
    expired.onsuccess()
    rows.clear()
    for (const [id, row] of pending) rows.set(id, row)
    tx.oncomplete()
  })
  return tx
}

beforeEach(async () => {
  rows.clear()
  abort = false
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('IDBKeyRange', { upperBound: (n: number) => n })
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { result: { transaction, close: () => {} }, onsuccess: () => {} }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  })
  key = await makeKey()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('encrypted composer attachments', () => {
  it('round-trips binary bytes and metadata at the 12 MiB photo limit without base64', async () => {
    const bytes = new Uint8Array(12 * 1024 * 1024)
    bytes.set([0, 10, 255, 128])
    bytes[bytes.length - 1] = 211
    const source = new File([bytes], '雪\n🌈.webp', { type: 'image/webp', lastModified: 0 })
    const id = await storeDraftFile(scope, key, source)
    const row = rows.get(id)!
    expect(Object.keys(row).sort()).toEqual(['cipher', 'createdAt', 'iv'])
    expect(row.cipher.byteLength).toBeLessThan(source.size + 128)
    const restored = await readDraftFile(scope, key, id)
    expect(restored).toMatchObject({ name: source.name, type: source.type, lastModified: 0, size: source.size })
    expect(Buffer.from(await restored.arrayBuffer()).equals(bytes)).toBe(true)
  })

  it('uses fresh identifiers and IVs, authenticates scope, key and id, and deletes selectively', async () => {
    const id = await storeDraftFile(scope, key, file)
    const other = await storeDraftFile(scope, key, file)
    expect(other).not.toBe(id)
    const row = rows.get(id)!
    expect(row.iv).not.toEqual(rows.get(other)!.iv)
    for (const text of [scope, file.name, file.type, 'private text']) {
      expect(Buffer.from(row.cipher).includes(text)).toBe(false)
    }
    for (const changed of [['other', 'device', 7], ['author', 'other', 7], ['author', 'device', 8]]) {
      await expect(readDraftFile(JSON.stringify(changed), key, id)).rejects.toBeDefined()
    }
    await expect(readDraftFile(scope, await makeKey(), id)).rejects.toBeDefined()
    rows.set(other, row)
    await expect(readDraftFile(scope, key, other)).rejects.toBeDefined()
    await removeDraftFile(other)
    await expect(readDraftFile(scope, key, other)).rejects.toThrow('unavailable')
    expect(await (await readDraftFile(scope, key, id)).text()).toBe('private text')
    new Uint8Array(row.cipher)[0] ^= 1
    await expect(readDraftFile(scope, key, id)).rejects.toBeDefined()
  })

  it('reclaims only files older than seven days on write', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const first = await storeDraftFile(scope, key, file)
    now.mockReturnValue(1000 + 7 * 86_400_000)
    const next = await storeDraftFile(scope, key, file)
    expect(rows.has(first)).toBe(true)
    now.mockReturnValue(1001 + 7 * 86_400_000)
    const latest = await storeDraftFile(scope, key, file)
    expect([...rows.keys()]).toEqual([next, latest])
  })

  it('reports aborted writes and unavailable storage without returning a reference', async () => {
    abort = true
    await expect(storeDraftFile(scope, key, file)).rejects.toThrow('quota')
    vi.stubGlobal('indexedDB', undefined)
    await expect(storeDraftFile(scope, key, file)).rejects.toBeDefined()
    expect(rows.size).toBe(0)
  })
})
