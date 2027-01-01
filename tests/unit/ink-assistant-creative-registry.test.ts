import { describe, expect, it, vi } from 'vitest'
import { catalogTools } from '../../api/lib/ink-assistant/read-policy.js'
import { toolRegistry } from '../../api/lib/ink-assistant/tool-loop.js'
import { creativeTools } from '../../api/lib/ink-assistant/creative-tools.js'
import { applySessionToolPolicy, getAgentDefinition, getToolsForAgent } from '../../api/lib/agent/agents.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { fixture, origin, target } from './ink-assistant.fixture.js'

describe('创作阅读权限与目录', () => {
  it('registers one strictly read-only operation per creative lookup, with recheckable permissions', () => {
    const main = getToolsForAgent(getAgentDefinition('orchestrator'), 'build')
    const granted = applySessionToolPolicy(main, 'build', null, 'read_only')
    for (const tool of creativeTools) {
      const name = tool.definition.function.name
      expect(toolRegistry.filter(item => item.definition.function.name === name)).toEqual([tool])
      expect(tool.kind).toBe('read')
      expect(catalogTools).toContain(name)
      expect(granted.find(t => t.name === name)).toMatchObject({ readOnly: true, permission: { build: 'allow' } })
    }
    expect(catalogTools).toContain('quality_analyze')
  })
  it('uses the ordinary assistant turn and the current chapter without dispatching a writing run', async () => {
    const f = fixture()
    await f.adopt()
    const inspect = vi.fn(async () => ({ book: target.novelTitle, data: { currentReport: null, localMetrics: { paragraphCount: 2 } },
      refs: [{ chapterId: 'chapter-2', savedAt: origin }] }))
    Object.assign(f.studio, { creative: { inspect } })
    queueTools(f, [[discover('quality_report_get')], [nativeCall('quality_report_get', {
      book: target.novelTitle, orderIndex: 2, analyze: true,
    })]], '这章有两段，当前没有独立审稿报告。')
    const reply = await f.say('核对雾港来信第二章的质量报告和段落统计。')
    expect(reply.text).toContain('两段')
    expect(inspect).toHaveBeenCalledWith({ owner: 'a', novelId: 'book', sessionId: undefined },
      { name: 'quality_report_get', orderIndex: 2, page: 1, analyze: true })
    expect(f.studio.send).not.toHaveBeenCalled()
    f.state.allowed = false
    expect(JSON.stringify((await f.view()).turns)).not.toContain('两段')
  })
})
