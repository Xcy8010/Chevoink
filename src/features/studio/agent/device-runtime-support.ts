// A device may support fetch + cancellation but lack the newer AbortSignal helpers.
// Own the timer until the whole JSON receipt (including the streamed body) is read.
export function checkDeviceAbort(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
}

export async function withDeviceDeadline<T>(parent: AbortSignal | undefined, ms: number | null,
  request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (parent) checkDeviceAbort(parent)
  const controller = new AbortController()
  // Some WebViews don't reject a pending response.json() when fetch is
  // cancelled. End our wait too, without ever consuming a late receipt.
  let rejectWait!: (error: unknown) => void
  const aborted = new Promise<never>((_, reject) => { rejectWait = reject })
  const cancel = (error: unknown) => {
    rejectWait(error)
    controller.abort(error)
  }
  const stop = () => cancel(parent?.reason ?? new DOMException('Aborted', 'AbortError'))
  parent?.addEventListener('abort', stop, { once: true })
  const timer = ms === null ? undefined : setTimeout(() => cancel(new DOMException('Request timed out', 'TimeoutError')), ms)
  try {
    const result = await Promise.race([aborted, request(controller.signal)])
    checkDeviceAbort(controller.signal)
    return result
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort', stop)
  }
}

// Same UUID v4 wire format for claim IDs and author submissions in older WebViews.
export function deviceRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(bytes, (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + n.toString(16).padStart(2, '0')).join('')
}

export function deviceRuntimeSupported() {
  return typeof fetch === 'function' && typeof AbortController === 'function'
    && typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
}
