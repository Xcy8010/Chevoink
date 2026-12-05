import { z } from 'zod'

const catalogReader = 'execution_context_read'
const routineTools = ['novel_get_context', 'chapter_read', 'todo_write']
const manuscriptTools = ['chapter_read', 'chapter_write', 'chapter_append', 'chapter_edit_range', 'chapter_create',
  'story_compiler_prepare', 'scene_task_build', 'continuity_validate', 'quality_analyze', 'chapter_bridge_commit', 'plan_read', 'plan_save']
const researchTools = ['web_search', 'web_read', 'read_file', 'view_image', 'research_report_save', 'research_report_read']

export type DeviceToolWindowWork = {
  viewHash: string
  focus: 'manuscript' | 'research' | 'general'
  tools: { name: string; estimatedTokens: number }[]
  requested: string[]
  tokenAllowance: number
}
export const deviceToolWindowSchema = z.object({
  viewHash: z.string().regex(/^[a-f0-9]{64}$/),
  names: z.array(z.string().min(1).max(96)).max(256).refine(names => new Set(names).size === names.length),
}).strict()
export type DeviceToolWindow = z.infer<typeof deviceToolWindowSchema>

/** Select only model-visible definitions. The complete effective catalog
 * remains available through the existing context reader, with unchanged grants. */
export function chooseDeviceToolWindow(work: DeviceToolWindowWork): DeviceToolWindow {
  const available = new Map(work.tools.map(tool => [tool.name, tool]))
  if (!available.has(catalogReader)) return { viewHash: work.viewHash, names: work.tools.map(tool => tool.name) }

  const selected = new Set([catalogReader, ...work.requested.filter(name => available.has(name))])
  const focused = work.focus === 'manuscript' ? manuscriptTools : work.focus === 'research' ? researchTools : []
  let used = [...selected].reduce((tokens, name) => tokens + available.get(name)!.estimatedTokens, 0)
  for (const name of ['ask_user', ...focused, ...routineTools]) {
    const tool = available.get(name)
    if (!tool || selected.has(name) || used + tool.estimatedTokens > work.tokenAllowance) continue
    selected.add(name)
    used += tool.estimatedTokens
  }

  // Preserve the source order so the authoritative request is deterministic.
  return { viewHash: work.viewHash, names: work.tools.filter(tool => selected.has(tool.name)).map(tool => tool.name) }
}

/** Model-side catalog only; never written into the author transcript or
 * treated as an invocation, approval, or result. */
export function describeDeviceToolWindow(available: readonly string[], selected: readonly string[]): string | undefined {
  const visible = new Set(selected)
  const remaining = available.filter(name => !visible.has(name))
  if (!remaining.length) return undefined
  return [
    '本轮调用原生工具时，只能使用本轮随请求给出完整参数定义的工具。以下仍可按需加载。',
    remaining.join('、'),
    '需要其中的工具时先调用 execution_context_read，传入 toolNames；下一轮加载该工具的定义，再按作者原要求操作。工具名列表不授予新权限，也不代表任何操作已完成。',
  ].join('\n')
}
