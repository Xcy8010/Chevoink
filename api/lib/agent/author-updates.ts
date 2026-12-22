import { isDeepStrictEqual } from 'node:util'
import type { OpenAIToolDefinition, ToolCallRequest } from '../ai-service.js'

// Compatibility for frozen requests only. Current runs use assistant content.
// This field is part of the wire format only. Empty or absent means silence.
const updateField = { type: 'string', description: '首项先写给作者的进展，同批勿重复。' }
const writingActions = new Set(['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range',
  'chapter_read', 'plan_read', 'memory_search', 'memory_save', 'skill_load', 'quality_analyze',
  'continuity_validate', 'chapter_review_batch', 'creative_critique'])

export function hasAuthorUpdate(tool: OpenAIToolDefinition) {
  const { properties } = tool.function.parameters
  return writingActions.has(tool.function.name) && !tool.function.strict
    && isDeepStrictEqual((properties as Record<string, unknown> | undefined)?.authorUpdate, updateField)
}

// Reconstruct the original effect schema from the authenticated wire view.
export function effectView(tool: OpenAIToolDefinition): OpenAIToolDefinition {
  if (!hasAuthorUpdate(tool)) return tool
  const parameters = { ...tool.function.parameters }
  const { authorUpdate: _update, ...properties } = parameters.properties as Record<string, unknown>
  return { ...tool, function: { ...tool.function, parameters: { ...parameters, properties } } }
}

// Some providers use punctuation alone for a skipped batch entry.
function publicUpdate(value: unknown) {
  return typeof value === 'string' && /[^\s\p{P}]/u.test(value) ? value.trim() : undefined
}

// Only a complete first string can be previewed before long chapter arguments.
export function previewAuthorUpdate(raw: string) {
  const first = /^\s*\{\s*"authorUpdate"\s*:\s*("(?:[^"\\]|\\.)*")\s*[,}]/u.exec(raw)
  if (!first) return
  try { return publicUpdate(JSON.parse(first[1])) } catch { return }
}

export function takeAuthorUpdate(call: ToolCallRequest) {
  if (call.incomplete) return
  let args: unknown
  try { args = JSON.parse(call.arguments) } catch { return }
  if (!args || typeof args !== 'object' || !('authorUpdate' in args)) return
  const { authorUpdate, ...effect } = args
  call.arguments = JSON.stringify(effect)
  return publicUpdate(authorUpdate)
}
