import type { OpenAIToolDefinition } from '../../api/lib/ai-service.js'

const updateField = { type: 'string', description: '首项先写给作者的进展，同批勿重复。' }
const writingActions = new Set(['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range',
  'chapter_read', 'plan_read', 'memory_search', 'memory_save', 'skill_load', 'quality_analyze',
  'continuity_validate', 'chapter_review_batch', 'creative_critique'])

export function withAuthorUpdates(tools: OpenAIToolDefinition[]) {
  return tools.map(tool => {
    const fn = tool.function
    const { properties } = fn.parameters
    if (fn.strict || !writingActions.has(fn.name) || !properties || typeof properties !== 'object'
      || 'authorUpdate' in properties) return tool
    return { ...tool, function: { ...fn, parameters: { ...fn.parameters,
      properties: { authorUpdate: updateField, ...properties } } } }
  })
}
