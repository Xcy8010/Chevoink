async function openKey() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ink.retry.v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('keys')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    // WebCrypto cannot be awaited inside an IndexedDB transaction. Recheck
    // under the write lock before inserting, even in browsers without Web Locks.
    function readOrInsert(candidate?: CryptoKey) {
      return new Promise<CryptoKey | undefined>((resolve, reject) => {
        const tx = db.transaction('keys', candidate ? 'readwrite' : 'readonly')
        const store = tx.objectStore('keys')
        const read = store.get(1)
        read.onsuccess = () => {
          if (!read.result && candidate) {
            try { store.add(candidate, 1) } catch { tx.abort() }
          }
        }
        tx.oncomplete = () => resolve(read.result ?? candidate)
        tx.onabort = () => reject(tx.error)
      })
    }
    const current = await readOrInsert()
    if (current) return current
    const candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    return (await readOrInsert(candidate))!
  } finally {
    db.close()
  }
}

export function deviceKey(): Promise<CryptoKey> {
  return globalThis.navigator?.locks ? navigator.locks.request('ink.retry.v1', openKey) : openKey()
}

function encode(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export async function encryptTab(key: CryptoKey, scope: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encoder = new TextEncoder()
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(scope) },
    key, encoder.encode(text))
  return encode(iv) + encode(new Uint8Array(cipher))
}

export async function decryptTab(key: CryptoKey, scope: string, raw: string) {
  // The 12-byte IV has no base64 padding, so both parts decode together.
  const binary = atob(raw)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  const data = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: new TextEncoder().encode(scope),
  }, key, bytes.subarray(12))
  return new TextDecoder().decode(data)
}
