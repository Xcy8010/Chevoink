const database = 'ink.draft.files.v1'
const lifetime = 7 * 24 * 60 * 60_000
type StoredFile = { createdAt: number; iv: Uint8Array<ArrayBuffer>; cipher: ArrayBuffer }

async function access<T>(mode: IDBTransactionMode, run: (files: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(database, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('files').createIndex('createdAt', 'createdAt')
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('files', mode)
      const request = run(tx.objectStore('files'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? new Error('Draft file transaction aborted'))
    })
  } finally {
    db.close()
  }
}

function binding(scope: string, id: string, createdAt: number) {
  return new TextEncoder().encode(JSON.stringify([database, scope, id, createdAt]))
}

export async function storeDraftFile(scope: string, key: CryptoKey, file: File): Promise<string> {
  const id = crypto.randomUUID()
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const createdAt = Date.now()
  // JSON escapes embedded line breaks. The first LF separates metadata from arbitrary raw bytes.
  const header = JSON.stringify([file.name, file.type, file.lastModified])
  const plain = await new Blob([header, '\n', file]).arrayBuffer()
  const cipher = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: binding(scope, id, createdAt),
  }, key, plain)
  await access('readwrite', files => {
    const expired = files.index('createdAt').getAllKeys(IDBKeyRange.upperBound(createdAt - lifetime, true))
    expired.onsuccess = () => {
      for (const oldId of expired.result) files.delete(oldId)
    }
    return files.add({ createdAt, iv, cipher } satisfies StoredFile, id)
  })
  return id
}

export async function readDraftFile(scope: string, key: CryptoKey, id: string): Promise<File> {
  const row = await access<StoredFile | undefined>('readonly', files => files.get(id))
  if (!row) throw new Error('Draft file unavailable')
  const plain = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: row.iv, additionalData: binding(scope, id, row.createdAt),
  }, key, row.cipher)
  const bytes = new Uint8Array(plain)
  const end = bytes.indexOf(10)
  if (end < 0) throw new Error('Invalid draft file')
  const [name, type, lastModified] = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)))
  return new File([bytes.subarray(end + 1)], name, { type, lastModified })
}

export async function removeDraftFile(id: string): Promise<void> {
  await access('readwrite', files => files.delete(id))
}
