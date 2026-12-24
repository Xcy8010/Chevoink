import { createHash } from 'node:crypto'
import { fetch as undiciFetch } from 'undici'
import { z } from 'zod'
import { recordRecoveredYunshuImageResponse } from './yunshu-request-link.js'
import { readImageResponse, storeImageResponse, type ImageResponseIdentity } from './agent/provider-image-storage.js'

const endpointSchema = z.enum(['https://yunshu.chevolink.com/v1/images/generations', 'https://yunshu.chevolink.com/v1/images/edits'])
const bindingSchema = z.object({ attemptId: z.string().uuid(), endpoint: endpointSchema, credentialHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
type Binding = z.infer<typeof bindingSchema>
const digest = (endpoint: string, attemptId: string, apiKey: string) =>
  createHash('sha256').update('chevoink:image-recovery:v1\0' + endpoint + '\0' + attemptId + '\0' + apiKey).digest('hex')

/** The original platform key stays in memory. Only its per-attempt binding is
 * persisted atomically with the existing dispatch permit. */
export const isYunshuImageEndpoint = (endpoint: string) => endpointSchema.safeParse(endpoint).success

export function yunshuImageRecoveryBinding(endpoint: string, attemptId: string, apiKey: string): Binding | undefined {
  const target = endpointSchema.safeParse(endpoint)
  if (!target.success || !z.string().uuid().safeParse(attemptId).success || !apiKey) return undefined
  return { endpoint: target.data, attemptId, credentialHash: digest(endpoint, attemptId, apiKey) }
}

export function yunshuImageRequestHeaders(endpoint: string, attemptId?: string): Record<string, string> {
  return endpointSchema.safeParse(endpoint).success && z.string().uuid().safeParse(attemptId).success
    ? { 'X-Chevoink-Image-Request-Id': attemptId! } : {}
}

export function readYunshuImageRecoveryBinding(snapshot: unknown): Binding | undefined {
  const parsed = z.object({ yunshuImageRecovery: bindingSchema }).safeParse(snapshot)
  return parsed.success ? parsed.data.yunshuImageRecovery : undefined
}

type Saved = NonNullable<Awaited<ReturnType<typeof readImageResponse>>>
type Recovery = { kind: 'saved'; saved: Saved } | { kind: 'pending' | 'unavailable' }

/** A GET cannot dispatch or purchase an image. 404/410/old APIs only mean
 * this retrieval has no result: they never authorize another provider POST. */
export async function recoverYunshuImageResponse(identity: ImageResponseIdentity, binding: Binding | undefined,
  apiKey: string, deadline: number, signal?: AbortSignal, usageLogId?: string): Promise<Recovery> {
  if (!binding || binding.attemptId !== identity.attemptId
    || digest(binding.endpoint, binding.attemptId, apiKey) !== binding.credentialHash) return { kind: 'unavailable' }
  signal?.throwIfAborted()
  const deferred = (): Recovery => ({ kind: Date.now() < deadline ? 'pending' : 'unavailable' })
  const timeout = AbortSignal.timeout(20_000), combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const target = 'https://yunshu.chevolink.com/v1/images/results/' + binding.attemptId
  let response: Awaited<ReturnType<typeof undiciFetch>>
  try {
    response = await undiciFetch(target, { method: 'GET', redirect: 'error', signal: combined,
      headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' } })
  } catch {
    signal?.throwIfAborted()
    return deferred()
  }
  if (response.status !== 200 || response.headers.get('X-Chevoink-Image-Result') !== 'ready'
    || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => undefined)
    return response.status === 202 || response.status === 429 || response.status >= 500 ? deferred() : { kind: 'unavailable' }
  }
  // Do not treat an interrupted GET as a fresh provider result. A concurrent
  // owner might already have sealed the exact original response.
  if (!response.body) return deferred()
  try {
    const saved = await storeImageResponse(identity, 200, response.body)
    if (usageLogId) await recordRecoveredYunshuImageResponse(response, identity.userId, identity.attemptId, usageLogId)
    return { kind: 'saved', saved }
  } catch (error) {
    signal?.throwIfAborted()
    const existing = await readImageResponse(identity)
    if (existing) return { kind: 'saved', saved: existing }
    if (typeof error === 'object' && error && 'code' in error && error.code === 'RUNTIME_IMAGE_RESPONSE_INTERRUPTED') return deferred()
    throw error
  }
}
