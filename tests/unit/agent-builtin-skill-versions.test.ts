import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_SKILL_PACK_VERSION, frozenV411BuiltinCatalog, frozenV410BuiltinCatalog, frozenV401BuiltinCatalog, frozenV400BuiltinCatalog, frozenV360BuiltinCatalog, frozenV350BuiltinCatalog, historicalBuiltinCatalog, skillCatalog, loadSkill, routeSkills } from '../../api/lib/agent/skills/index.js'
import { createHash } from 'node:crypto'
import { buildCustomSkillArtifacts } from '../../api/lib/agent/skills/custom.js'
import { resolveEnabledRuntimeSkills, resolveRuntimeSkillContext, syncBuiltinSkillCatalog } from '../../api/lib/agent/skills/service.js'
import { prisma } from '../../api/lib/prisma.js'

afterEach(() => vi.restoreAllMocks())

describe('versioned built-in writing resources', () => {
  it('creates the current pack and preserves 4.0.1, 4.0.0 and 3.5.0 immutable assets', async () => {
    vi.spyOn(prisma.agentSkillDefinition, 'findMany').mockResolvedValue([])
    vi.spyOn(prisma.agentSkillDefinition, 'upsert').mockResolvedValue({} as never)
    vi.spyOn(prisma.agentSkillVersion, 'findMany').mockResolvedValue([])
    const versions = vi.spyOn(prisma.agentSkillVersion, 'createMany').mockResolvedValue({ count: 0 })
    await syncBuiltinSkillCatalog(prisma)
    const batch = versions.mock.calls[0]?.[0]
    expect(versions).toHaveBeenCalledTimes(1)
    expect(batch?.skipDuplicates).toBe(true)
    const submitted = Array.isArray(batch?.data) ? batch.data : []
    const changed = ['cn-scene-task.v3', 'cn-webfiction-draft.v3', 'cn-emotion-grounding.v3']
    for (const skillId of changed) {
      for (const version of ['4.0.0', '4.0.1', '4.1.0', '4.1.1', BUILTIN_SKILL_PACK_VERSION]) {
        expect(submitted.find(item => item.skillId === skillId && item.version === version))
          .toMatchObject({ version, contentHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
      }
    }
    // Exact pre-change manifest/instructions hash witnessed in the diagnostic.
    const frozen = submitted.find(item => item.skillId === 'cn-webfiction-draft.v3' && item.version === '3.5.0')
    expect(frozen?.contentHash).toBe('7b1046fb8e355b16f1b0d303ae9624e4a820b926f3f642a668664eb7fd5be421')
  })

  it('keeps dialogue guidance in new drafts without rewriting the recorded pack', () => {
    const voice = (catalog: typeof skillCatalog) => loadSkill('cn-character-voice.v3', 'draft', 'balanced', catalog)
    expect(voice(skillCatalog)).toContain('让一句意思说完')
    expect(voice(skillCatalog)).toContain('留下停顿')
    expect(loadSkill('cn-scene-task.v3', 'draft', 'balanced', skillCatalog)).toContain('对方拿什么换')
    expect(loadSkill('cn-prose-specificity.v3', 'draft', 'balanced', skillCatalog)).toContain('若删后看不懂利害')
    expect(voice(frozenV410BuiltinCatalog)).toContain('只在带来行动、态度或信息变化时添加对白动作')
  })

  it('does not write or lock shared rows when the catalog is already current', async () => {
    vi.spyOn(prisma.agentSkillDefinition, 'findMany').mockResolvedValue(skillCatalog.map(skill => ({
      id: skill.id, name: skill.name, description: skill.description, license: skill.license,
      status: skill.status, defaultVersion: skill.version,
    })) as never)
    vi.spyOn(prisma.agentSkillVersion, 'findMany').mockResolvedValue([
      ...historicalBuiltinCatalog, ...frozenV350BuiltinCatalog, ...frozenV360BuiltinCatalog, ...frozenV400BuiltinCatalog, ...frozenV401BuiltinCatalog, ...frozenV410BuiltinCatalog, ...frozenV411BuiltinCatalog, ...skillCatalog,
    ].map(skill => ({ skillId: skill.id, version: skill.version })) as never)
    const updateDefinition = vi.spyOn(prisma.agentSkillDefinition, 'upsert')
    const createVersions = vi.spyOn(prisma.agentSkillVersion, 'createMany')
    await syncBuiltinSkillCatalog(prisma)
    expect(updateDefinition).not.toHaveBeenCalled()
    expect(createVersions).not.toHaveBeenCalled()
  })

  it('keeps the existing code-asset policy for built-ins and respects disabled and custom locked versions', async () => {
    const instructions = { draft: '合成角色用短句表达兴奋，不回避关键问题。' }
    const artifacts = buildCustomSkillArtifacts({ name: '合成声口', description: '声口', intents: ['write'], modes: ['build'], phases: ['draft'],
      triggerPhrases: ['合成角色'], negativeTriggerPhrases: [], instructions, tokenBudget: 300, priority: 70 }, '0.1.0', 'user')
    vi.spyOn(prisma.agentSkillInstallation, 'findMany').mockResolvedValue([
      { skillId: 'cn-webfiction-draft.v3', enabled: true, lockedVersion: '3.0.0', skill: { source: 'builtin', status: 'active', versions: [{ version: '3.0.0', instructions: { draft: '合成旧版资源' } }] } },
      { skillId: 'cn-scene-task.v3', enabled: false, lockedVersion: '3.0.0', skill: { source: 'builtin' } },
      { skillId: 'custom.fixture', enabled: true, lockedVersion: '0.1.0', skill: { id: 'custom.fixture', name: '合成声口', description: '声口', source: 'user', status: 'active',
        license: 'Proprietary-Author-Owned', defaultVersion: '0.2.0', versions: [
          { version: '0.1.0', status: 'active', instructions: artifacts.instructions, manifest: artifacts.manifest },
          { version: '0.2.0', status: 'active', instructions: { draft: '不可误用的新版本' }, manifest: artifacts.manifest },
        ] } },
    ] as never)
    const runtime = await resolveEnabledRuntimeSkills('fixture-user', 'fixture-novel')
    const current = runtime.find(skill => skill.id === 'cn-webfiction-draft.v3')!
    expect(current).toBe(skillCatalog.find(skill => skill.id === current.id))
    expect(current.version).toBe(BUILTIN_SKILL_PACK_VERSION)
    expect(current.resources.draft).toContain('面板、提示、数值、纸面文字和直接引文')
    expect(current.resources.draft).not.toContain('低修辞预算')
    expect(runtime.some(skill => skill.id === 'cn-scene-task.v3')).toBe(false)
    expect(runtime.find(skill => skill.id === 'custom.fixture')).toMatchObject({ version: '0.1.0', resources: instructions })
  })

  it('a saved 4.0 router keeps unloaded 4.0 resources and disabled installations', async () => {
    vi.spyOn(prisma.agentSkillRun, 'findFirst').mockResolvedValue({ routerVersion: '4.0.0', selected: [], loaded: [] } as never)
    vi.spyOn(prisma.agentRun, 'findFirst').mockResolvedValue(null)
    vi.spyOn(prisma.agentSkillInstallation, 'findMany').mockResolvedValue([{ skillId: 'cn-character-voice.v3', enabled: false }] as never)
    const readVersion = vi.spyOn(prisma.agentSkillVersion, 'findUnique')
    const runtime = await resolveRuntimeSkillContext('u', 'n', 'old-40')
    expect(runtime.routerVersion).toBe('4.0.0')
    expect(runtime.catalog).toEqual(frozenV400BuiltinCatalog.filter(skill => skill.id !== 'cn-character-voice.v3'))
    expect(runtime.catalog.every(skill => skill.version === '4.0.0')).toBe(true)
    expect(readVersion).not.toHaveBeenCalled()
    expect(routeSkills({ mode: 'build', intent: 'write', freedom: 'balanced', prompt: '写下一章', ...runtime }).reasonCodes).not.toContain('DRAFT_FOUNDATION')
  })

  it.each(['4.1.0', '4.2.0'])('preserves the exact 4.0.0 resources and routing for %s', async routerVersion => {
    const skill = frozenV400BuiltinCatalog[3]
    const saved = { routerVersion, selected: [{ id: skill.id, version: skill.version }], loaded: [] }
    const before = structuredClone(saved)
    vi.spyOn(prisma.agentSkillRun, 'findFirst').mockResolvedValue(saved as never)
    vi.spyOn(prisma.agentRun, 'findFirst').mockResolvedValue(null)
    vi.spyOn(prisma.agentSkillInstallation, 'findMany').mockResolvedValue([])
    const result = await resolveRuntimeSkillContext('u', 'n', 'old-writing-run')
    expect(result).toMatchObject({ routerVersion })
    expect(result.catalog).toEqual(frozenV400BuiltinCatalog)
    expect(saved).toEqual(before)
    const routed = routeSkills({ mode: 'build', intent: 'write', freedom: 'balanced', prompt: '续写下一章，减少 A I 痕迹。', ...result })
    expect(routed.reasonCodes).toEqual(expect.arrayContaining(['STYLE_RISK_HIGH', 'DRAFT_FOUNDATION']))
    expect(loadSkill('cn-scene-task.v3', 'draft', 'balanced', result.catalog)).toContain('每个场景都要有目标、阻力和状态变化')
  })

  it('a saved 3.7 router retains every 3.6 resource', async () => {
    vi.spyOn(prisma.agentSkillRun, 'findFirst').mockResolvedValue({ routerVersion: '3.7.0', selected: [], loaded: [] } as never)
    vi.spyOn(prisma.agentRun, 'findFirst').mockResolvedValue(null)
    vi.spyOn(prisma.agentSkillInstallation, 'findMany').mockResolvedValue([])
    const readVersion = vi.spyOn(prisma.agentSkillVersion, 'findUnique')
    const result = await resolveRuntimeSkillContext('u', 'n', 'old-37')
    expect(result.routerVersion).toBe('3.7.0')
    expect(result.catalog).toEqual(frozenV360BuiltinCatalog)
    expect(result.catalog.every(skill => skill.version === '3.6.0')).toBe(true)
    expect(readVersion).not.toHaveBeenCalled()
    for (const old of result.catalog) expect(frozenV400BuiltinCatalog.find(skill => skill.id === old.id)?.resources).toEqual(old.resources)
    expect(routeSkills({ mode: 'build', intent: 'revise', freedom: 'balanced', prompt: '减少 A I 痕迹，保留原事实。' }).selected.map(s => s.id))
      .toEqual(routeSkills({ mode: 'build', intent: 'revise', freedom: 'balanced', prompt: '减少 A I 痕迹，保留原事实。', routerVersion: '3.7.0', catalog: result.catalog }).selected.map(s => s.id))
  })

  it('a 3.6 router keeps the entire 3.5 pack at later phases, including previously unloaded skills', async () => {
    vi.spyOn(prisma.agentSkillRun, 'findFirst').mockResolvedValue({ routerVersion: '3.6.0', selected: [], loaded: [] } as never)
    vi.spyOn(prisma.agentRun, 'findFirst').mockResolvedValue(null)
    vi.spyOn(prisma.agentSkillInstallation, 'findMany').mockResolvedValue([])
    const readVersion = vi.spyOn(prisma.agentSkillVersion, 'findUnique')
    const before = createHash('sha256').update(JSON.stringify(frozenV350BuiltinCatalog)).digest('hex')
    const runtime = await resolveRuntimeSkillContext('u', 'n', 'old-run')
    expect(runtime.catalog).toEqual(frozenV350BuiltinCatalog)
    expect(runtime.catalog.every(skill => skill.version === '3.5.0')).toBe(true)
    expect(loadSkill('cn-prose-specificity.v3', 'critique', 'balanced', runtime.catalog)).not.toContain('当前表达负担')
    expect(readVersion).not.toHaveBeenCalled()
    expect(createHash('sha256').update(JSON.stringify(frozenV350BuiltinCatalog)).digest('hex')).toBe(before)
  })

  it('new drafts load prose foundations while frozen routers retain their original ranking', () => {
    const input = { mode: 'build' as const, intent: 'write' as const, freedom: 'balanced' as const, prompt: '续写下一章，少解释，完成连续性与人类感检查。' }
    const current = routeSkills(input)
    const old = routeSkills({ ...input, routerVersion: '3.6.0', catalog: frozenV350BuiltinCatalog })
    const frozen = routeSkills({ ...input, routerVersion: '4.0.0' })
    expect(frozen.selected.map(skill => skill.id)).toEqual(old.selected.map(skill => skill.id))
    expect(frozen.reasonCodes).toEqual(old.reasonCodes)
    expect(current.reasonCodes).toContain('DRAFT_FOUNDATION')
    expect(current.selected.map(skill => skill.id)).toContain('cn-webfiction-draft.v3')
    expect(current.selected.map(skill => skill.id)).toContain('cn-prose-specificity.v3')
    expect(frozen.selected.map(skill => skill.id)).not.toContain('cn-prose-specificity.v3')
    expect(loadSkill('cn-webfiction-draft.v3', 'draft', 'balanced', frozenV400BuiltinCatalog)).toContain('同句或跨句释因前')
    expect(loadSkill('cn-webfiction-draft.v3', 'draft', 'balanced')).not.toContain('同句或跨句释因前')
    expect(loadSkill('cn-prose-specificity.v3', 'critique', 'balanced')).toContain('证据必须包含拟修改对象')
  })

  it('resumes an owned old run with its saved router and exact immutable resource, without changing stored records', async () => {
    const saved = { routerVersion: '3.1.0', selected: [{ id: 'cn-webfiction-draft.v3', name: '正文', version: '3.0.1' }], loaded: [] }
    const read = vi.spyOn(prisma.agentSkillRun, 'findFirst').mockResolvedValue(saved as never)
    vi.spyOn(prisma.agentRun, 'findFirst').mockResolvedValue(null)
    vi.spyOn(prisma.agentSkillInstallation, 'findMany').mockResolvedValue([])
    const version = vi.spyOn(prisma.agentSkillVersion, 'findUnique').mockResolvedValue({ status: 'active', instructions: { draft: '合成的冻结原资源' } } as never)
    const result = await resolveRuntimeSkillContext('fixture-user', 'fixture-novel', 'fixture-run')
    expect(read).toHaveBeenCalledWith({ where: { runId: 'fixture-run', userId: 'fixture-user', novelId: 'fixture-novel' } })
    expect(result.routerVersion).toBe('3.1.0')
    expect(result.catalog.find(skill => skill.id === 'cn-webfiction-draft.v3')).toMatchObject({ version: '3.0.1', resources: { draft: '合成的冻结原资源' } })
    expect(result.catalog.find(skill => skill.id === 'cn-scene-task.v3')).toBe(historicalBuiltinCatalog.find(skill => skill.id === 'cn-scene-task.v3'))
    expect(version).toHaveBeenCalledOnce()
    version.mockResolvedValue(null)
    await expect(resolveRuntimeSkillContext('fixture-user', 'fixture-novel', 'fixture-run')).rejects.toMatchObject({ code: 'SKILL_FROZEN_VERSION_UNAVAILABLE' })
  })
})
