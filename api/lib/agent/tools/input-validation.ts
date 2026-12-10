import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'
import { chapterInputForReadback } from './chapter-arguments.js'
import type { AgentTool } from './types.js'
import { z } from 'zod'
import { coerceToolArgumentEnvelope } from './argument-coercion.js'
import { decodeToolArgumentContainers } from './argument-container-decoding.js'

/** Shared by live dispatch and durable pre-execution rejection. Pure only. */
export function normalizeToolInput(tool: Pick<AgentTool, 'coerceArgs'> & Partial<Pick<AgentTool, 'parameters' | 'name'>>, raw: unknown, readbackEnabled = agentReviewReadbackEnabled()): unknown {
  // Old context receipts are not executable arguments, even if a wrapper or
  // permissive schema could otherwise turn an excerpt into a valid write.
  if (raw && typeof raw === 'object' && '_contextCompacted' in raw && raw._contextCompacted === true) {
    throw new Error('Historical context excerpt cannot be executed')
  }
  const envelope = coerceToolArgumentEnvelope(raw)
  if (envelope && typeof envelope === 'object' && '_contextCompacted' in envelope && envelope._contextCompacted === true) {
    throw new Error('Historical context excerpt cannot be executed')
  }
  const scoped = chapterInputForReadback(tool.name, envelope, readbackEnabled)
  const coerced = tool.coerceArgs ? tool.coerceArgs(scoped, readbackEnabled) : scoped
  const normalized = tool.parameters ? decodeToolArgumentContainers(tool.parameters, coerced) : coerced
  if (!(tool.parameters instanceof z.ZodObject) || !normalized || typeof normalized !== 'object' || Array.isArray(normalized)) return normalized
  const result = { ...normalized } as Record<string, unknown>
  for (const [key, value] of Object.entries(result)) {
    // Coercers may materialize missing optional fields as undefined. Put them
    // back in their JSON representation before durable parameter comparison.
    // Only trim blank identifiers when optional; preserve empty replacement
    // text, or whitespace that the user actually wants to write/search.
    const field = tool.parameters.shape[key]
    if (value === undefined || (/Id$/.test(key) && typeof value === 'string' && !value.trim() && field?.safeParse(undefined).success)) delete result[key]
  }
  return result
}

export function validateToolInput(tool: Pick<AgentTool, 'parameters'>, normalized: unknown) {
  return tool.parameters.safeParse(normalized)
}
