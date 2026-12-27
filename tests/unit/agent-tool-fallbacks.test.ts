import { describe, expect, it } from 'vitest'

import { buildAgentIdentityPrompt } from '../../api/lib/agent/context.js'
import { parseResearchSynthesis } from '../../api/lib/agent/research-dossier.js'
import { coerceToolArgumentEnvelope } from '../../api/lib/agent/tools/argument-coercion.js'
import { getToolByName } from '../../api/lib/agent/tools/registry.js'
import { normalizeToolInput } from '../../api/lib/agent/tools/input-validation.js'
import { parseIndependentContinuityResult, parseContinuityPatches, continuityReviewTail, continuityCriticSystem } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { BUILT_IN_MODEL_TIERS, type ResearchDossierBuild } from '../../shared/contracts/index.js'
import { AGENT_PANEL_WIDTH_LIMITS, WORK_CONVERSATION_WIDTH_LIMITS } from '../../src/features/studio/panel-widths.js'

const researchInput: ResearchDossierBuild = {
  triggerReason: 'new_book',
  triggerSignals: ['只有一句新书描述'],
  topic: '县城旧案与熟人社会',
  genre: '现实悬疑',
  targetAudience: '偏好强情节与人物关系的读者',
  targetPlatform: '番茄小说',
  queries: ['现实悬疑 开篇 读者期待'],
  forceRefresh: false,
}

describe('Agent 工具协议与结构化输出兜底', () => {
  it('accepts fused minimal patches but rejects ambiguous, overlapping and invented anchors', () => {
    const parse = (patches: unknown, text = '左手受伤，右手提灯。') => parseContinuityPatches(JSON.stringify({ findings: [], patches }), text)
    expect(parse([{ oldText: '右手', newText: '左手' }])).toEqual([{ oldText: '右手', newText: '左手' }])
    expect(parse([{ oldText: '不存在', newText: '新文' }])).toBeNull()
    expect(parse([{ oldText: '手', newText: '脚' }])).toBeNull()
    expect(parse([{ oldText: '左手受伤', newText: '受伤' }, { oldText: '受伤', newText: '包扎' }])).toBeNull()
    expect(parse([{ oldText: 'aaa', newText: 'b' }], 'aaaa')).toBeNull()
    expect(parse([{ oldText: '右手', newText: '右手' }])).toEqual([])
    expect(parseContinuityPatches('{"findings":[]}', '原文')).toBeNull()
  })
  it('uses previous findings only as clues with a converging recheck contract', () => {
    const finding = { signal: 'body', severity: 'error', evidence: '左手受伤', suggestion: '保留伤势限制' }
    const tail = continuityReviewTail({ independentCheck: 'complete', checkedRevision: 3, findings: [finding] }, 4, false)
    expect(tail).toContain('旧引文须在本轮段落重新定位')
    expect(tail).toContain('逐项核对原问题与实际修改')
    expect(tail).toContain('sourceEvidence')
    expect(tail).toContain('只读复核')
    expect(tail).toContain('左手受伤')
    expect(continuityReviewTail({ independentCheck: 'unavailable', checkedRevision: 3, findings: [finding] }, 4, true)).not.toContain('左手受伤')
  })
  it('keeps factual reviews concise and binds both source quotations', () => {
    expect(continuityCriticSystem).toContain('同一时刻、同一对象、同一维度互斥')
    expect(continuityCriticSystem).toContain('一个事实只报一次')
    expect(continuityCriticSystem).toContain('sourceEvidence')
    expect(continuityCriticSystem).toContain('现金与银行余额不同不等于矛盾')
    expect(continuityCriticSystem).toContain('跨时刻核查原文已确立的持续约束')
    expect(continuityCriticSystem).toContain('实际满足解除条件')
    expect(continuityCriticSystem).toContain('故事行动或已设规则中成立')
  })
  it('parses complete continuity envelopes mechanically without hiding damaged reports', () => {
    expect(parseIndependentContinuityResult('报告：{"findings":[],}')).toEqual({ structured: true, findings: [] })
    expect(parseIndependentContinuityResult('{"findings":[],}', 1).structured).toBe(false)
    for (const raw of ['{"findings":[],"findings":[]}', '{"findings":[]} {"issues":[]}', '{"findings":[],"issues":[]}', '{"findings":[', '[{"findings":[]}]']) {
      expect(parseIndependentContinuityResult(raw).structured).toBe(false)
    }
    const raw = JSON.stringify({ findings: [{ signal: 'object', severity: 'error', evidence: "前章已保存原文：'已卖出铜钱' / 当前正文：'铜钱仍在手中'", suggestion: '核实归属' }] })
    expect(parseIndependentContinuityResult(raw).findings[0].sourceEvidence).toEqual([{ source: 'previous', quote: '已卖出铜钱' }, { source: 'current', quote: '铜钱仍在手中' }])
    expect(parseIndependentContinuityResult(raw, 1).findings[0].sourceEvidence).toBeUndefined()
  })
  it('统一解包字符串 arguments 与命名参数列表', () => {
    expect(coerceToolArgumentEnvelope({ arguments: '{"title":"第六章规划","content":"完整正文"}' })).toEqual({ title: '第六章规划', content: '完整正文' })
    expect(coerceToolArgumentEnvelope([
      { name: 'title', value: '第六章规划' },
      { name: 'content', value: '完整正文' },
    ])).toEqual({ title: '第六章规划', content: '完整正文' })
  })

  it('研究档案参数缺省时生成安全查询，不再因包装和别名校验失败', () => {
    const tool = getToolByName('research_dossier_build')
    const coerced = tool?.coerceArgs?.({ arguments: JSON.stringify({ research_topic: '县城旧案', category: '现实悬疑', signals: '新书只有一句描述' }) })
    const parsed = tool?.parameters.safeParse(coerced)
    expect(parsed?.success).toBe(true)
    // registry 里工具参数统一按 ZodType<unknown> 存储，断言内收窄成具体形状
    if (parsed?.success) expect((parsed.data as { queries: string[] }).queries).toHaveLength(1)
  })

  it('前三章试制可修复 snake_case 与字符串列表，保留已提供的完整文学决定', () => {
    const tool = getToolByName('first_three_prototype_build')
    const coerced = tool?.coerceArgs?.({
      arguments: JSON.stringify({
        genre_risks: '避免设定堆砌；避免主角全知',
        story_directions: [
          { id: 'dir-a', name: '边镇旧案', reader_promise: '三章内形成第一次证据反转', conflict_engine: '失踪卷宗牵涉主角的旧友',
            unique_point: '主角必须在保密与公开证据之间选择', genre_risk: '不能把旧友身份直接当作罪证' },
          { name: '熟人关系网', reader_promise: '以邻里证言交叉揭露旧案', conflict_engine: '证人顾虑家人而拒绝出面',
            unique_point: '每条证词都有可核对的日常物证', genre_risk: '避免巧合代替证据' },
        ],
        selected_direction_id: 'dir-a',
        volume_spine: '旧案重启；关系阻力；证据反转',
        chapter_blueprints: [1, 2, 3].map(order => ({
          order_index: order, name: `合成第${order}章`, chapter_job: '让主角确认卷宗缺页', concrete_event: '旧档案室的目录与卷宗页数不符',
          protagonist_choice: '主角先复制目录再询问旧友', consequence: '询问使旧友知道调查已开始，没有新增人身损失',
          new_information: '缺失页码对应旧友当年的值班日', exit_hook: '旧友交来另一份签名不同的目录', quality_risks: '不提前认定旧友有罪',
        })),
      }),
    })
    const parsed = tool?.parameters.safeParse(coerced)
    expect(parsed?.success).toBe(true)
    if (parsed?.success) {
      const data = parsed.data as { directions: unknown[]; chapterBlueprints: { orderIndex: number }[] }
      expect(data.directions).toHaveLength(2)
      expect(data.chapterBlueprints.map((item) => item.orderIndex)).toEqual([1, 2, 3])
    }
  })

  it('研究综合模型输出不完整或无 JSON 时仍返回可用且不伪造事实卡的档案', () => {
    const aliased = parseResearchSynthesis(JSON.stringify({
      reader_promise: '三章内兑现旧案第一次反转',
      abandonment_risks: '开篇只讲背景',
      unique_points: ['关系代价推动查案'],
      suggestions: ['每章形成一次可见选择'],
    }), researchInput, 2)
    expect(aliased.readerPromise).toContain('三章内')
    expect(aliased.recommendations).toHaveLength(1)

    const fallback = parseResearchSynthesis('模型未返回有效内容', researchInput, 2)
    expect(fallback.readerPromise).toContain(researchInput.topic)
    expect(fallback.factCards).toEqual([])
  })

  it('连续性复核无 JSON 时退回空 finding，并兼容 issues 别名', () => {
    expect(parseIndependentContinuityResult('无有效内容')).toEqual({ findings: [], structured: false })
    expect(parseIndependentContinuityResult('{}')).toEqual({ findings: [], structured: false })
    expect(parseIndependentContinuityResult('{"findings":null}')).toEqual({ findings: [], structured: false })
    expect(parseIndependentContinuityResult('{"findings":[]}')).toEqual({ findings: [], structured: true })
    expect(parseIndependentContinuityResult(JSON.stringify({ issues: [{ signal: 'body', severity: 'warning', evidence: '伤势前后不一致', suggestion: '保留伤势限制' }] }))).toMatchObject({ structured: true, findings: [{ signal: 'body' }] })
    const tool = getToolByName('continuity_validate')
    expect(tool?.parameters.parse(normalizeToolInput(tool!, { compilation_id: 'compilation-1' }))).toMatchObject({ compilationId: 'compilation-1' })
    expect(tool?.parameters.safeParse({}).success).toBe(true)
  })
})

describe('模型身份、排序与聊天区尺寸契约', () => {
  it.each([
    ['lite', '轻量模型'], ['speed', '极速模型'], ['standard', '标准模型'], ['performance', '性能模型'], ['ultimate', '极致模型'],
  ] as const)('%s 服务档位 %s 不冒充底层模型ID', (tier, label) => {
    const prompt = buildAgentIdentityPrompt(tier)
    expect(prompt).toContain('你的名字是墨域写作助手')
    expect(prompt).not.toContain('小墨')
    expect(prompt).toContain('只在作者问你是谁时介绍自己')
    expect(prompt).not.toContain('我是墨域写作助手')
    expect(prompt).toContain('你是 Chevoink Agent')
    expect(prompt).toContain(`服务档位为「${label}」`)
    expect(prompt).toContain('产品档位不是真实模型 ID')
    expect(prompt).not.toContain(`正式模型 ID：「我是${label}`)
  })

  it('自定义档如实报出作者自己接入的真实模型 ID', () => {
    const prompt = buildAgentIdentityPrompt('custom', 'deepseek-chat')
    expect(prompt).toContain('你的名字是墨域写作助手')
    expect(prompt).not.toContain('小墨')
    expect(prompt).toContain('deepseek-chat')
    expect(prompt).toContain('当前自定义模型标识为')
    expect(buildAgentIdentityPrompt('custom')).toContain('未提供可核实的模型标识')
  })

  it('内置模型使用固定产品顺序而非倍率顺序', () => {
    expect(BUILT_IN_MODEL_TIERS).toEqual(['lite', 'speed', 'standard', 'performance', 'ultimate'])
  })

  it('IDE Agent 面板保留可完整操作的最小宽度', () => {
    expect(AGENT_PANEL_WIDTH_LIMITS.min).toBeGreaterThanOrEqual(400)
  })

  it('Work 侧栏折叠后仍保留可完整对话的宽度', () => {
    expect(WORK_CONVERSATION_WIDTH_LIMITS.collapsedMin).toBeGreaterThanOrEqual(360)
    expect(WORK_CONVERSATION_WIDTH_LIMITS.collapsedMin).toBeLessThanOrEqual(WORK_CONVERSATION_WIDTH_LIMITS.expanded)
  })
})
