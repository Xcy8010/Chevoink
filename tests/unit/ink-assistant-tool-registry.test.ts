import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentRegistry, applySessionToolPolicy, getAgentDefinition, getToolsForAgent, governedPolicyKey } from '../../api/lib/agent/agents.js'
import { getDurableToolAdapterNames } from '../../api/lib/agent/runtime-tool-step.js'
import { intersectToolAuthority, snapshotToolAuthority } from '../../api/lib/agent/tool-authority.js'
import { allTools, getToolByName, toOpenAITools } from '../../api/lib/agent/tools/registry.js'
import { executionContextReadTool } from '../../api/lib/agent/tools/task-context-tools.js'
import type { AgentTool } from '../../api/lib/agent/tools/types.js'
import { resolveAgent2FeatureFlags } from '../../api/lib/agent2-feature-flags.js'

const modes = ['plan', 'build', 'review'] as const
const main = getAgentDefinition('orchestrator')
const names = (tools: AgentTool[]) => tools.map(tool => tool.name)
const fullPolicy = { network: 'allow', contentWrite: 'allow', bulkWrite: 'allow', publish: 'allow', destructive: 'allow' }
const blocked = { network: 'deny', contentWrite: 'deny', bulkWrite: 'deny', publish: 'deny', destructive: 'deny' }

afterEach(() => vi.unstubAllEnvs())

describe('小墨交办所沿用的写作工具权限', () => {
  it('keeps every documented mode, session policy and confirmation requirement in sync with the executable registry', () => {
    const inventory = readFileSync(new URL('../../docs/INK-WRITING-TOOLS.md', import.meta.url), 'utf8')
      .split(/\r?\n/).filter(line => line.startsWith('| `'))
      .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()))
    const expected = allTools.map(tool => [
      '`' + tool.name + '`', tool.title, ...modes.map(mode => tool.permission[mode]), governedPolicyKey(tool) ?? '—',
      [tool.readOnly && 'R', tool.alwaysConfirm && 'C', tool.dangerous && 'D'].filter(Boolean).join('') || '—',
    ])
    expect(inventory).toEqual(expected)
    expect(new Set(names(allTools)).size).toBe(inventory.length)
    for (const tool of allTools) expect(getToolByName(tool.name)).toBe(tool)
    // task_respond is a terminal native answer in the legacy loop only.
    // execution_context_read is scoped per task and is not a global grant.
    expect(getDurableToolAdapterNames().sort()).toEqual([
      ...names(allTools).filter(name => name !== 'task_respond'), executionContextReadTool.name,
    ].sort())
  })

  it.each(modes)('retains exactly the registered %s tools and schemas under every relevant role ceiling', mode => {
    vi.stubEnv('NOVEL_IMPORT_ENABLED', 'true')
    const eligible = allTools.filter(tool => tool.permission[mode] !== 'deny' && tool.name !== 'goal_report')
    const tools = getToolsForAgent(main, mode, undefined, { goalOwned: true, taskResponse: true })
    expect(names(tools)).toEqual(names(eligible))
    const visible = toOpenAITools(tools)
    expect(visible.map(tool => tool.function.name)).toEqual(names(eligible))
    for (const item of visible) expect(item.function.parameters, item.function.name).toMatchObject({ type: 'object' })

    const ordinary = getToolsForAgent(main, mode)
    expect(names(ordinary)).toEqual(names(eligible).filter(name => name !== 'goal_read' && name !== 'task_respond'))
    for (const agent of agentRegistry.filter(role => role.tools !== '*' && role.modes.includes(mode))) {
      expect(names(getToolsForAgent(agent, mode)), agent.type)
        .toEqual(names(ordinary).filter(name => agent.tools.includes(name)))
    }
    vi.stubEnv('NOVEL_IMPORT_ENABLED', 'false')
    expect(names(getToolsForAgent(main, mode))).toEqual(names(ordinary).filter(name => name !== 'novel_import'))
  })

  it.each(modes)('cannot widen %s permissions through session settings, a child grant or a read-only workspace', mode => {
    vi.stubEnv('NOVEL_IMPORT_ENABLED', 'true')
    const tools = getToolsForAgent(main, mode)
    const unrestricted = applySessionToolPolicy(tools, mode, fullPolicy, 'full_access')
    const defaults = snapshotToolAuthority(applySessionToolPolicy(tools, mode, null), mode)
    const denied = applySessionToolPolicy(tools, mode, blocked)
    const readOnly = applySessionToolPolicy(tools, mode, fullPolicy, 'read_only')
    expect(names(unrestricted)).toEqual(names(tools))
    expect(names(denied)).toEqual(names(tools.filter(tool => !governedPolicyKey(tool))))
    expect(names(readOnly)).toEqual(names(tools.filter(tool => tool.readOnly || ['model_assign', 'agent_configure'].includes(tool.name))))
    for (const tool of unrestricted) {
      const key = governedPolicyKey(tool)
      const base = getToolByName(tool.name)!
      expect(tool.permission[mode], tool.name).toBe(base.permission[mode])
      expect(defaults.get(tool.name), tool.name).toEqual({
        permission: key && key !== 'contentWrite' ? 'ask' : base.permission[mode],
        alwaysConfirm: base.alwaysConfirm === true, dangerous: base.dangerous === true,
      })
    }
    // A refreshed session or a newly selected sub-agent cannot restore a removed
    // parent grant, or reduce a parent ask to an allow.
    const ceiling = snapshotToolAuthority(denied, mode)
    expect(names(intersectToolAuthority(unrestricted, mode, ceiling))).toEqual(names(denied))
    const inherited = snapshotToolAuthority(intersectToolAuthority(unrestricted, mode, defaults), mode)
    for (const [name, grant] of defaults) {
      expect(inherited.get(name), name).toEqual({ ...grant, permission: grant.alwaysConfirm ? 'ask' : grant.permission })
    }
  })

  it('preserves feature rollouts for structure, changes, memory, skills, craft, quality and research', () => {
    const flags = resolveAgent2FeatureFlags()
    const enabled = { ...flags, volume: true, changeSet: true, memory2: true, skill2: true, storyCompiler: true,
      humanityQuality: true, craftLibrary: true, researchDossier: true }
    const families = {
      volume: ['volume_create', 'chapter_move_to_volume'], changeSet: ['entity_resolve', 'changeset_apply'],
      memory2: ['memory_event_save', 'memory_review_list'], skill2: ['skill_catalog', 'skill_load', 'skill_install_writing'],
      storyCompiler: ['chapter_bridge_commit', 'continuity_validate'], humanityQuality: ['quality_analyze', 'quality_report_get'],
      craftLibrary: ['craft_search', 'style_profile_extract', 'style_learn'], researchDossier: ['first_three_prototype_build', 'research_dossier_get'],
    }
    const all = names(getToolsForAgent(main, 'build', enabled))
    for (const [flag, samples] of Object.entries(families)) {
      const reduced = names(getToolsForAgent(main, 'build', { ...enabled, [flag]: false }))
      for (const name of samples) {
        expect(all).toContain(name)
        expect(reduced, flag).not.toContain(name)
      }
      expect(reduced).toContain('chapter_read')
    }
  })
})
