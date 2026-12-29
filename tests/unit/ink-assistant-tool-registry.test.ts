import { projectCatalog } from '../../api/lib/ink-assistant/studio-catalog.js'
import { studioLookup } from '../../api/lib/ink-assistant/studio-tools.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { fixture } from './ink-assistant.fixture.js'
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
      craftLibrary: ['craft_search', 'style_profile_extract', 'style_learn', 'style_create', 'style_apply'], researchDossier: ['first_three_prototype_build', 'research_dossier_get'],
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

describe('paginated Studio discovery from the executable registry', () => {
  it.each(modes)('returns every permitted %s operation exactly once without IDs or private configuration', async mode => {
    vi.stubEnv('NOVEL_IMPORT_ENABLED', 'true')
    const allowed = applySessionToolPolicy(getToolsForAgent(main, mode), mode, fullPolicy, 'full_access')
    const catalog = projectCatalog(allowed, mode, true, true)
    expect(catalog.map(item => item.name)).toEqual(names(allowed))
    const f = fixture()
    Object.assign(f.studio, { catalog: vi.fn(async () => catalog) })
    const entry: RecordEntry = { phase: 'pending', epoch: 0, version: 1, fingerprint: 'test', studioFocus: {},
      turn: { id: 'test', at: new Date(f.state.now).toISOString(), message: '可以使用哪些工具？', reply: { text: '' } } }
    const visible = []
    for (let page = 1; page <= Math.ceil(catalog.length / 16); page++) {
      const result = await studioLookup(f.studio, 'a', entry, { action: 'catalog', mode, page }, '小墨', f.state.now)
      if (!('工具' in result) || !result.工具) throw new Error('Missing registry page')
      expect(result.匹配).toBe(catalog.length)
      expect(result.工具.length).toBeLessThanOrEqual(16)
      visible.push(...result.工具)
    }
    expect(visible.map(([name]) => name)).toEqual(names(allowed))
    expect(JSON.stringify(visible)).not.toMatch(/parameters|userId|modelConfig|toolPolicy|sessionId|novelId/u)
    for (const [name, title, access, handoff] of visible) {
      const tool = getToolByName(name)!
      expect(title).toBe(tool.title)
      expect(access).toBe(tool.alwaysConfirm || tool.dangerous || tool.permission[mode] === 'ask' ? '需确认' : tool.readOnly ? '读取' : '操作')
      if (['session_rename', 'novel_rename', 'chapter_rename', 'entity_rename_preview', 'style_create'].includes(name)) expect(handoff).toBe('可交办')
      if (['novel_publish', 'cover_apply', 'account_profile', 'read_file', 'view_image', 'task_scope_bind', 'style_apply'].includes(name)) {
        expect(handoff).toBe('需在对应流程执行')
      }
    }
    expect(projectCatalog(allowed, mode, false, false).some(item => item.name === 'chapter_review_batch')).toBe(false)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})
