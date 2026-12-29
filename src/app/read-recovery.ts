import { getSessionToken, selectedDevice } from '@/lib/auth-token'
import { useShellStore } from '@/store/useShellStore'

const DELAYS = [350, 1000] as const
const RECOVERY_WINDOW = 8_000
const TRANSIENT_STATUS = new Set([408, 500, 502, 503, 504])
// The server's actual infrastructure envelopes (not provider/business errors).
const INFRASTRUCTURE_CODE = new Set(['INTERNAL_SERVER_ERROR', 'DATABASE_UNAVAILABLE'])

export class ReadNetworkError extends Error {
  readonly cause: unknown
  constructor(cause: unknown) {
    super('网络暂时不可用，请稍后再试。')
    this.cause = cause
    this.name = 'ReadNetworkError'
  }
}

export function isTransientReadResponse(status: number, raw: string) {
  if (!TRANSIENT_STATUS.has(status)) return false
  try {
    const result = JSON.parse(raw) as { success?: boolean; error?: { code?: string } }
    // Structured application errors preserve their original semantics.
    const code = result?.error?.code
    if (result?.success === true) return false
    if (result?.success === false || code) return typeof code === 'string' && INFRASTRUCTURE_CODE.has(code)
    return true
  } catch {
    // Reverse proxies may respond with an HTML or empty gateway error.
    return true
  }
}

/** A post-recovery terminal read may still be eligible for a later online
 * refresh, but only known transport/infrastructure failures. */
export function isTransientReadError(error: unknown) {
  if (error instanceof ReadNetworkError || error instanceof Error && error.name === 'TimeoutError') return true
  if (!error || typeof error !== 'object' || !('status' in error) || typeof error.status !== 'number') return false
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  return TRANSIENT_STATUS.has(error.status) && (!code || INFRASTRUCTURE_CODE.has(code))
}
function sessionOwner() {
  const state = useShellStore.getState()
  return [state.sessionUser?.id, state.deviceSessionId, selectedDevice(), getSessionToken()]
}

function sameOwner(a: ReturnType<typeof sessionOwner>, b: ReturnType<typeof sessionOwner>) {
  return a.every((value, index) => value === b[index])
}

/** Pin a private media view and subsequent manual read to its original owner. */
export function readOwnerGuard() {
  const owner = sessionOwner()
  return () => sameOwner(owner, sessionOwner())
}

function abortReason(signal: AbortSignal) {
  return signal.reason ?? new DOMException('请求已取消。', 'AbortError')
}

// Retry waits are bounded and cancelable even while a browser/WebView is
// offline; the normal query observer can resume later on the online event.
function waitForRetry(signal: AbortSignal, delay: number, until: number): Promise<boolean> {
  if (signal.aborted) return Promise.reject(abortReason(signal))
  if (Date.now() + delay >= until) return Promise.resolve(false)
  return new Promise((resolve, reject) => {
    let ready = false
    const settle = (ok: boolean, error?: unknown) => {
      clearTimeout(timer); clearTimeout(deadline)
      signal.removeEventListener('abort', cancel)
      if (typeof window !== 'undefined') window.removeEventListener('online', wake)
      if (error !== undefined) reject(error)
      else resolve(ok)
    }
    const wake = () => {
      if (ready && (typeof navigator === 'undefined' || navigator.onLine !== false)) settle(true)
    }
    const cancel = () => settle(false, abortReason(signal))
    const timer = setTimeout(() => { ready = true; wake() }, delay)
    const deadline = setTimeout(() => settle(false), Math.max(0, until - Date.now()))
    signal.addEventListener('abort', cancel, { once: true })
    if (typeof window !== 'undefined') window.addEventListener('online', wake)
  })
}

type ReadOptions = { timeoutMs?: number; retryRead?: boolean }

/** The only automatic replay boundary for ordinary API reads. Never repeats a
 * write, chargeable action or arbitrary query function. The original response
 * body and business status remain available to the existing client parser. */
async function readResponse<T extends { rawText: string }>(input: string, init: RequestInit, options: ReadOptions,
  body: (response: Response) => Promise<T>, checkOwnerOnResult = false) {
  const read = ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase()) && init.body == null && options.retryRead !== false
  const owner = read && init.credentials !== 'omit' ? sessionOwner() : null
  const controller = new AbortController()
  const caller = init.signal
  const cancel = () => controller.abort(caller?.reason)
  if (caller?.aborted) cancel()
  else caller?.addEventListener('abort', cancel, { once: true })
  const timeoutMs = options.timeoutMs ?? (read ? 30_000 : 0)
  const timeout = timeoutMs > 0 ? setTimeout(() => controller.abort(new DOMException('请求超时，请稍后再试。', 'TimeoutError')), timeoutMs) : undefined
  let recoveryUntil: number | undefined
  const signal = controller.signal
  const check = (retry: boolean) => {
    if (signal.aborted) throw abortReason(signal)
    if (retry && owner && !sameOwner(owner, sessionOwner())) throw new DOMException('请求账号已切换。', 'AbortError')
  }
  try {
    for (let attempt = 0; ; attempt++) {
      check(attempt > 0)
      let response: Response, payload: T
      try {
        response = await fetch(input, timeoutMs > 0 || caller ? { ...init, signal } : init)
        payload = await body(response)
      } catch (error) {
        if (signal.aborted) throw abortReason(signal)
        if (!read || !(error instanceof TypeError)) throw error
        recoveryUntil ??= Date.now() + RECOVERY_WINDOW
        if (attempt < DELAYS.length && await waitForRetry(signal, DELAYS[attempt], recoveryUntil)) continue
        throw new ReadNetworkError(error)
      }
      if (checkOwnerOnResult) check(true)
      if (!read || !isTransientReadResponse(response.status, payload.rawText) || attempt >= DELAYS.length) {
        return { response, ...payload }
      }
      recoveryUntil ??= Date.now() + RECOVERY_WINDOW
      const retryAfter = response.headers.get('Retry-After')
      const seconds = retryAfter === null ? NaN : Number(retryAfter)
      const requestedDelay = Number.isFinite(seconds) ? Math.max(0, seconds * 1000)
        : retryAfter ? Math.max(0, Date.parse(retryAfter) - Date.now()) : 0
      if (!await waitForRetry(signal, Math.max(DELAYS[attempt], requestedDelay || 0), recoveryUntil)) return { response, ...payload }
    }
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
    caller?.removeEventListener('abort', cancel)
  }
}

export function readApiResponse(input: string, init: RequestInit = {}, options: ReadOptions = {}) {
  return readResponse(input, init, options, async response => ({ rawText: await response.text() }))
}

/** The same bounded transport, without treating successful media bytes as
 * text. Retryable error envelopes are still classified by the shared rules. */
export function readApiBlobResponse(input: string, init: RequestInit = {}, options: ReadOptions = {}) {
  return readResponse(input, init, options, async response => response.ok
    ? { blob: await response.blob(), rawText: '' }
    : { blob: undefined, rawText: TRANSIENT_STATUS.has(response.status) ? await response.text() : '' }, true)
}
