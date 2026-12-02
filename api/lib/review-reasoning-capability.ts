import { Agent, fetch, type Dispatcher, type Response } from 'undici'
import { z } from 'zod'
import { parsePublicHttpUrl, publicEgressLookup, readBoundedPublicBody } from './public-http.js'

const efforts = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const reviewReasoningSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('off'), parameter: z.enum(['thinking', 'effort']), protocol: z.literal('responses').optional() }),
  z.object({ kind: z.literal('effort'), effort: z.enum(efforts), protocol: z.literal('responses').optional() }),
])
export type ReviewReasoning = z.infer<typeof reviewReasoningSchema>
export const verifiedReviewRoutesSchema = z.object({
  revision: z.number().int(),
  settings: z.record(z.string(), reviewReasoningSchema),
})
type ReviewRoute = {
  reviewReasoning?: ReviewReasoning
  reviewReasoningRoutes?: Record<string, ReviewReasoning>
  modelConfigId?: string
  physicalRouteId?: string
  weightedRoute?: { source: 'primary' } | { source: 'candidate'; candidateId: string }
}

export function reviewReasoningForRoute(runtime: ReviewRoute): ReviewReasoning | undefined {
  if (!runtime.reviewReasoningRoutes) return runtime.reviewReasoning
  const id = runtime.physicalRouteId ?? (runtime.weightedRoute?.source === 'candidate'
    ? runtime.weightedRoute.candidateId : runtime.modelConfigId)
  return id ? runtime.reviewReasoningRoutes[id] : undefined
}

export function lowestReviewReasoningEffort(evidence: readonly unknown[]): ReviewReasoning | undefined {
  const effort = efforts.find(candidate => evidence.includes(candidate))
  return effort ? { kind: 'effort', effort } : undefined
}

const modelList = z.object({ data: z.array(z.unknown()) })
const model = z.object({
  id: z.string(),
  effort: z.object({ supported_levels: z.array(z.string()) }).nullish(),
  thinking: z.object({ supported_modes: z.array(z.string()) }).nullish(),
})

/** A parameter name in a model catalog, by itself, describes no effective setting. */
export function readReviewReasoningFromModels(payload: unknown, modelName: string): ReviewReasoning | undefined {
  const listed = modelList.safeParse(payload)
  if (!listed.success) return
  const matching = listed.data.data.find(entry => !!entry && typeof entry === 'object' && 'id' in entry && entry.id === modelName)
  const parsed = model.safeParse(matching)
  if (!parsed.success) return
  const { effort, thinking } = parsed.data
  if (thinking?.supported_modes.includes('disabled')) return { kind: 'off', parameter: 'thinking' }
  if (effort?.supported_levels.includes('none')) return { kind: 'off', parameter: 'effort' }
  return lowestReviewReasoningEffort(effort?.supported_levels ?? [])
}

export async function discoverReviewReasoning(input: {
  baseUrl: string
  modelName: string
  apiKey: string
  signal?: AbortSignal
}, dispatcher?: Dispatcher): Promise<ReviewReasoning | undefined> {
  input.signal?.throwIfAborted()
  const ownDispatcher = dispatcher ? undefined : new Agent({
    connections: 1, maxHeaderSize: 16384, allowH2: false, connect: { lookup: publicEgressLookup, timeout: 2500 },
  })
  const timeout = AbortSignal.timeout(2500)
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
  let response: Response | undefined
  try {
    const endpoint = parsePublicHttpUrl(input.baseUrl)
    if (endpoint.search) return
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/models'
    response = await fetch(endpoint, { dispatcher: dispatcher ?? ownDispatcher, method: 'GET', redirect: 'manual', signal,
      headers: { Authorization: `Bearer ${input.apiKey}`, Accept: 'application/json' } })
    if (!response.ok) return
    const bytes = await readBoundedPublicBody(response, 256 * 1024)
    signal.throwIfAborted()
    return readReviewReasoningFromModels(JSON.parse(bytes.toString('utf8')), input.modelName)
  } catch {
    input.signal?.throwIfAborted()
    // An optional catalog request cannot invalidate a successful generation check.
    return undefined
  } finally {
    await response?.body?.cancel().catch(() => undefined)
    await ownDispatcher?.destroy().catch(() => undefined)
  }
}
