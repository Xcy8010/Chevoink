import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { retryEnvelope } from '@/features/ink-assistant/thread/retry-envelope'

const scope = JSON.stringify(['private-owner', 'device-session', 7])
const command = JSON.stringify([{ id: 'original-request', text: '原始消息', attachments: [{ name: '附件.txt' }] }])
const tab = new Map<string, string>()
const keys = new Map<number, CryptoKey>()

// Exercise real WebCrypto with just the key store's asynchronous get/add contract.
function transaction() {
  const read = { result: undefined as CryptoKey | undefined, onsuccess: () => {} }
  const tx = {
    oncomplete: () => {},
    objectStore: () => ({
      get(id: number) {
        queueMicrotask(() => {
          read.result = keys.get(id)
          read.onsuccess()
          tx.oncomplete()
        })
        return read
      },
      add(key: CryptoKey, id: number) { keys.set(id, key) },
    }),
  }
  return tx
}

beforeEach(() => {
  tab.clear()
  keys.clear()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('sessionStorage', {
    setItem: (k: string, v: string) => tab.set(k, v),
    getItem: (k: string) => tab.get(k),
    removeItem: (k: string) => tab.delete(k),
  })
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { result: { transaction, close: () => {} }, onsuccess: () => {} }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('private retry envelope', () => {
  it('keeps only one non-exportable key and retains the exact payload until delivery is confirmed across instances', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000)
    const plain = command.repeat(500)
    await retryEnvelope(scope).save(plain)
    const [[name, cipher]] = tab
    for (const value of ['private-owner', 'device-session', 'original-request', '原始消息', '附件.txt']) {
      expect(name + cipher).not.toContain(value)
    }
    const [key] = keys.values()
    expect(key).toMatchObject({ extractable: false, algorithm: { name: 'AES-GCM', length: 256 } })
    await retryEnvelope(scope).save(plain)
    expect(tab.size).toBe(1)
    expect(tab.get(name)?.slice(0, 16)).not.toBe(cipher.slice(0, 16))
    expect([...keys.values()]).toHaveLength(1)
    expect(keys.get(1)).toBe(key)
    const restored = retryEnvelope(scope)
    expect(await Promise.all([restored.read(), restored.read()])).toEqual([plain, plain])
    restored.clear()
    expect(tab.size).toBe(0)
  })

  it.each([
    ['other-owner', 'device-session', 7],
    ['private-owner', 'other-session', 7],
    ['private-owner', 'device-session', 8],
  ])('rejects changed binding %s %s %i', async (owner, device, epoch) => {
    await retryEnvelope(scope).save(command)
    expect(await retryEnvelope(JSON.stringify([owner, device, epoch])).read()).toBeUndefined()
    expect(tab.size).toBe(0)
  })

  it('keeps the recoverable ciphertext while a fresh tab instance decrypts or replaces it', async () => {
    const envelope = retryEnvelope(scope)
    await envelope.save(command)
    const reading = envelope.read()
    expect(tab.size).toBe(1)
    expect(await retryEnvelope(scope).read()).toBe(command)
    await reading
    const saving = envelope.save('another message')
    expect(tab.size).toBe(1)
    await saving
    expect(await envelope.read()).toBe('another message')
    envelope.clear()
    expect(tab.size).toBe(0)
  })

  it('discards tampering, future timestamps and expired payloads', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const envelope = retryEnvelope(scope)
    await envelope.save(command)
    const [[name, cipher]] = tab
    tab.set(name, (cipher[0] === 'A' ? 'B' : 'A') + cipher.slice(1))
    expect(await envelope.read()).toBeUndefined()
    for (const age of [-1, 1_800_000, 1_799_999]) {
      now.mockReturnValue(1000 + age)
      tab.set(name, cipher)
      expect(await envelope.read()).toBe(age === 1_799_999 ? command : undefined)
      expect(tab.size).toBe(age === 1_799_999 ? 1 : 0)
    }
  })

  it('fences stale saves and in-flight reads across clear and replacement', async () => {
    const first = retryEnvelope(scope)
    const next = retryEnvelope(scope)
    await Promise.all([first.save('stale'), next.save(command)])
    expect(await next.read()).toBe(command)
    await next.save(command)
    const pending = next.read()
    first.clear()
    expect(await pending).toBeUndefined()
    const saving = first.save(command)
    next.clear()
    await saving
    expect(tab.size).toBe(0)
    await first.save(command)
    first.clear()
    expect(tab.size).toBe(0)
  })

  it.each(['crypto', 'indexedDB', 'sessionStorage'])('remains memory-only without %s', async name => {
    vi.stubGlobal(name, undefined)
    const envelope = retryEnvelope(scope)
    await envelope.save(command)
    expect(tab.size).toBe(0)
    expect(await envelope.read()).toBeUndefined()
    expect(() => envelope.clear()).not.toThrow()
  })

  it('does not restore a retired command after a quota failure', async () => {
    const envelope = retryEnvelope(scope)
    await envelope.save(command)
    vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await envelope.save('replacement')
    expect(await envelope.read()).toBeUndefined()
  })
})
