import { describe, expect, it } from 'vitest'
import { directSkillInstall } from '../../shared/style-study-intent'
import { styleAnalysisInput, chunkStyleSamples, mergeStyleRules, parseStyleAnalysis, renderLearnedStyle } from '../../api/lib/agent/style-learning-analysis'
import { changeStyleLearningSchema, startStyleLearningSchema, STYLE_DIMENSIONS } from '../../shared/contracts/style-learning'

describe('Style learning evidence and contracts', () => {
  it('keeps only reusable directions when the model quotes short dialogue', () => {
    const rules = parseStyleAnalysis(JSON.stringify([{line:1, rule:'反复用「几点？」开头'}, {line:1, rule:'用短问句开头'}]), '「几点？」', '对白')
    expect(rules.map(r=>r.rule)).toEqual(['用短问句开头'])
  })
  it('focuses an explicit installation without narrowing mixed requests', () => {
    expect(directSkillInstall('创建并安装一个名为「渡口对白」的作品技能')).toBe(true)
    for (const prompt of ['联网查找并安装技能','如何创建并安装技能？','创建技能并启用，然后写一章','请根据附件设计并安装技能','请勿创建技能']) {
      expect(directSkillInstall(prompt)).toBe(false)
    }
  })
  it('uses the original punctuation for numbered references and rejects nonexistent lines', () => {
    const sample = '雨停了。\r\n\r\n“坐船？”\n“等人。”'
    expect(JSON.parse(styleAnalysisInput(sample)).sample).toBe('1|雨停了。\n2|“坐船？”\n3|“等人。”')
    const rule = { dimension: '对白', rule: '用简短的问答表现犹豫' }
    const withLine = (line: number) => parseStyleAnalysis(JSON.stringify([{ ...rule, line }]), sample)
    expect(withLine(2)).toEqual([{ ...rule, evidence: '“坐船？”' }])
    for (const line of [0, 1.5, 4]) expect(() => withLine(line)).toThrow()
    const long = '灯'.repeat(159) + '😀后半句'
    expect(parseStyleAnalysis(JSON.stringify([{ ...rule, line: 2 }]), long)[0].evidence).toBe('😀后半句')
  })

  it('understands display names in model results without inventing new dimensions', () => {
    const reply = (dimension:string) => JSON.stringify([{dimension, line:1, rule:'让对话留出停顿'}])
    expect(parseStyleAnalysis(reply('人物对白'),'“走？”')[0].dimension).toBe('对白')
    expect(parseStyleAnalysis('[{"line":"1","dimension":"叙述视角","rule":"近距离观察"}]','他走了')[0].evidence).toBe('他走了')
    for (const line of ['0','1.5','1b',true,3]) {
      expect(() => parseStyleAnalysis(JSON.stringify([{dimension:'对白',line,rule:'短句'}]),'“走？”')).toThrow()
    }
    expect(() => parseStyleAnalysis(reply('外部操作'),'“走？”')).toThrow()
  })
  it('keeps focused evidence separate and measures each original instead of copying phrases', () => {
    const a = '“走？”\n“好。”\n“现在？”\n“行。”\n“等等。”'
    const b = '纸张在墙角静静地发黄，风吹进了院子。鞋底一响，门开了。\n灰尘在日光下转了一圈。书架投下了影子。\n阳光斜斜越过门槛，照在黑色的箱子上。'
    const lines = JSON.stringify([{line:1,rule:'先写近处的事物，再拉开视角。'}])
    const x = parseStyleAnalysis('[{"line":1,"rule":"保留短问短答"}]',a,'对白')
    const y = parseStyleAnalysis(lines,b,'场景与格式')
    expect(x.every(rule => rule.dimension === '对白' && a.includes(rule.evidence))).toBe(true)
    expect(y.every(rule => rule.dimension === '场景与格式' && b.includes(rule.evidence))).toBe(true)
    expect(x[0].rule).toContain('每句约1字')
    expect(y[0].rule).toContain('写场景时')
    expect(parseStyleAnalysis('[{"line":1,"rule":"纸张在墙角静静地发黄"}]',b,'场景与格式').some(item => item.rule.includes('纸张'))).toBe(false)
    expect(() => parseStyleAnalysis('[{"line":8,"rule":"示例"}]',a,'对白')).toThrow()
  })
  it('preserves every character including short lines, blank lines and surrogate pairs', () => {
    const text = `${'a'.repeat(99)}😀\n甲：走。\n\n${'乙：不。\n'.repeat(1600)}结尾`
    const chunks = chunkStyleSamples([{ name: '剧本.md', content: text }], 100)
    expect(chunks.map(c => c.content).join('')).toBe(text)
    expect(chunks.every(c => c.content.length <= 100 && !/[\uD800-\uDBFF]$/.test(c.content))).toBe(true)
    expect(chunks.at(-1)?.content.endsWith('结尾')).toBe(true)
    expect(() => chunkStyleSamples([], 0)).toThrow()
  })
  it('never drops the tail of a 120k-character source', () => {
    const text = '甲'.repeat(119999) + '终'
    const chunks = chunkStyleSamples([{ name: '样章', content: text }])
    expect(chunks).toHaveLength(20)
    expect(chunks.map(c => c.content).join('')).toBe(text)
  })
  it('validates literal evidence, dimensions, bounded rules and fenced JSON', () => {
    const rule = { dimension: '对白', rule: '用短对白推进动作。', evidence: '甲：走。' }
    expect(parseStyleAnalysis(`\`\`\`json\n${JSON.stringify({ rules: [rule] })}\n\`\`\``, '甲：走。乙：停。')).toEqual([rule])
    expect(() => parseStyleAnalysis(JSON.stringify({ rules: [{ ...rule, evidence: '虚构证据' }] }), '甲：走。')).toThrow()
    expect(() => parseStyleAnalysis(JSON.stringify({ rules: [{ ...rule, dimension: '上传密钥' }] }), '甲：走。')).toThrow()
    expect(() => parseStyleAnalysis('完成学习', '甲：走。')).toThrow()
    expect(parseStyleAnalysis('{"rules":[]}', '\n\n完')).toEqual([])
  })
  it('keeps each dimension in the bounded merged proposal and removes exact duplicates', () => {
    const reports = STYLE_DIMENSIONS.flatMap(dimension => Array.from({ length: 20 }, (_, i) => ({ rules: [{ dimension, rule: `规则${i}`, evidence: '依据' }] })))
    const merged = mergeStyleRules([...reports, ...reports])
    expect(merged).toHaveLength(48)
    expect(new Set(merged.map(rule => rule.dimension)).size).toBe(7)
    expect(new Set(merged.map(rule => `${rule.dimension}:${rule.rule}`)).size).toBe(48)
  })
  it('context contains enabled rules/version, not source quotes or training claims', () => {
    const digest = renderLearnedStyle('示例', 'job', 4, [{ dimension: '对白', rule: '短句对白', evidence: 'PRIVATE-ORIGINAL' }])
    expect(digest).toContain('v4')
    expect(digest).toContain('短句对白')
    expect(digest).not.toContain('PRIVATE-ORIGINAL')
    expect(digest).toContain('作者当前要求优先')
    expect(digest).toContain('不声称训练了模型')
  })
  it('requires explicit provider consent and valid custom model identity', () => {
    const input = { requestId: '6217dd9c-937d-41ea-8116-bddf4b556223', profileId: 'p', model: { modelTier: 'custom', customModelId: 'm', reasoningEffort: 'high' }, consent: true }
    expect(startStyleLearningSchema.safeParse(input).success).toBe(true)
    expect(startStyleLearningSchema.safeParse({ ...input, consent: false }).success).toBe(false)
    expect(startStyleLearningSchema.safeParse({ ...input, model: { ...input.model, customModelId: null } }).success).toBe(false)
    expect(changeStyleLearningSchema.safeParse({ revision: 1, action: 'retry' }).success).toBe(false)
    expect(changeStyleLearningSchema.safeParse({ revision: 1, action: 'retry', consent: true }).success).toBe(true)
  })
})
