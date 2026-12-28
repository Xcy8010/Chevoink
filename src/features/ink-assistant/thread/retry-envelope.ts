import { decryptTab, deviceKey, encryptTab } from './tab-storage'

const slot = 'ink.retry.v1'
export const retryLifetime = 30 * 60_000
// All outbox instances in this tab share one slot, including during account changes.
let revision = 0

export function retryEnvelope(scope: string) {
  return {
    clear(): void {
      revision++
      try { sessionStorage.removeItem(slot) } catch { /* Storage disabled. */ }
    },
    async save(plain: string): Promise<void> {
      // Replace in one step. A reload while encrypting must not lose the
      // preceding unresolved submission.
      const version = ++revision
      const at = Date.now()
      try {
        const key = await deviceKey()
        if (version !== revision) return
        const encrypted = await encryptTab(key, scope, JSON.stringify([at, plain]))
        if (version === revision) sessionStorage.setItem(slot, encrypted)
      } catch {
        // A failed replacement must not bring a retired command back.
        if (version === revision) this.clear()
      }
    },
    async read(): Promise<string | undefined> {
      const version = revision
      let raw: string | null = null
      try {
        raw = sessionStorage.getItem(slot)
        if (!raw) return
        const [at, plain] = JSON.parse(await decryptTab(await deviceKey(), scope, raw))
        const age = Date.now() - at
        if (version === revision && age >= 0 && age < retryLifetime && typeof plain === 'string') return plain
      } catch { /* Unavailable, damaged or from a different session. */ }
      // A valid entry stays until a receipt or an explicit clear. Never
      // discard a newer save while resolving an earlier read.
      if (raw && version === revision) this.clear()
    },
  }
}
