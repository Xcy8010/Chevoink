import { describe, expect, it } from 'vitest'
import { ALL_NOVEL_TAGS, NOVEL_TAG_GROUPS } from '../../shared/contracts/novel-tags.js'
import { writingGenreCases } from '../agent-evals/writing-genre-cases.js'
import { buildGenreWritingDigest } from '../../api/lib/agent/knowledge/writing.js'
import { buildSkillExecutionDigest, routeSkills, skillCatalog } from '../../api/lib/agent/skills/index.js'
import { initialSkillReceipt } from '../../api/lib/agent/skills/receipts.js'
import { memoryExcerpt } from '../../api/lib/agent/story-memory.js'
import { renderPendingPromises } from '../../api/lib/agent/story-compiler.js'
import { draftRhythm, sceneStyleDigest } from '../../api/lib/agent/draft-rhythm.js'
import { mergeStyleRules, renderLearnedStyle } from '../../api/lib/agent/style-learning-analysis.js'

const guide = (tags: string[], prompt = '按细纲继续写下一章。') => buildGenreWritingDigest(tags, 3, prompt, true)
const route = (prompt: string) => routeSkills({ mode: 'build', intent: 'write', freedom: 'balanced', prompt })

describe('scene-aware writing resources', () => {
  it('represents every primary category twice plus mixed and payoff cases', () => {
    expect(writingGenreCases).toHaveLength(50)
    for (const tag of NOVEL_TAG_GROUPS.slice(0,2).flatMap(group => group.tags)) {
      expect(writingGenreCases.filter(item => item.tags.includes(tag)).length).toBeGreaterThanOrEqual(2)
    }
    for (const {tags, prompt} of writingGenreCases) {
      const result = guide(tags, prompt)
      expect(result, prompt).toBeTruthy()
      expect(result?.split('\n').length).toBeLessThanOrEqual(4)
      expect(guide([...tags].reverse(), prompt)).toBe(result)
    }
  })
  it.each(ALL_NOVEL_TAGS)('recognizes %s without requiring the author to name a tool', tag => {
    expect(guide([tag])).toContain('作品标签次级参考')
    expect(guide([tag,tag])).toBe(guide([tag]))
  })
  it('preserves setting when tone changes and leaves unknown genres open', () => {
    const result = guide(['历史','种田','经商','慢热'])
    expect(result).toContain('时代与机会')
    expect(result).toContain('劳动与回报')
    expect(result).toContain('慢热的积累')
    const mixed = guide(['古代言情','种田'], '写一场幽默的讨债戏。')
    expect(mixed).toContain('喜剧的节奏')
    expect(mixed).toContain('劳动与回报')
    expect(mixed).toContain('礼法与心意')
    expect(guide(['未分类'])).toBeNull()
    expect(guide(['竞技','电竞','群像'])).toContain('赛场选择')
    expect(guide(['悬疑','灵异'], '写轻松日常，先不揭底。')).not.toContain('压迫感营造')
    expect(guide(['竞技'], '他问“你喜欢爽文吗”，照原设定续写。')).not.toContain('爽文的阅读承诺')
    expect(guide(['竞技','爽文'], '写第一章，在选拔赛上赢回资格。')).not.toMatch(/问价|捡漏|报价/)
    expect(guide(['爽文'], '开篇捡漏，问价之前停笔。')).toContain('捡漏')
    const payoff = guide(['武侠','爽文','悬疑','推理'], '写第九十六章敌将交出兵符')
    expect(payoff).toContain('公平推理')
    expect(payoff).toContain('爽文的阅读承诺')
    expect(payoff).not.toContain('捡漏')
  })
  it('routes author instructions without treating dialogue or opted-out skills as requests', () => {
    const cast = '人物声口与知识边界'
    expect(route('写下一章，不要使用' + cast).selected.map(s => s.name)).not.toContain(cast)
    expect(route('写下一章，台词是“文风连续性很重要，人类感也要查”。').selected.map(s => s.id))
      .toEqual(route('写下一章').selected.map(s => s.id))
    expect(route('写下一章，不要进行人类感检查').reasonCodes).not.toContain('STYLE_RISK_HIGH')
    expect(route('写下一章，不要有AI味').reasonCodes).toContain('STYLE_RISK_HIGH')
    expect(route('写下一章，请用“文风连续性”。').selected[0].name).toBe('文风连续性')
    expect(route('写下一章，跳过 cn-character-voice.v3，请使用文风连续性').selected.map(s => s.name)).not.toContain(cast)
  })
  it('loads requested techniques, keeps fallback phase accurate, and stores no instructions', () => {
    const chosen = route('写下一章，区分声口、去重复、保持前文文风、核对伏笔衔接')
    expect(chosen.selected.map(item => item.name)).toEqual(expect.arrayContaining(['文风连续性','近期结构去重','人物声口与知识边界','章节桥接']))
    const late = { ...chosen.selected[0], phases: ['critique' as const], resources: { critique: 'private-instructions' } }
    const receipt = initialSkillReceipt({...chosen, selected: [late]})
    expect(receipt.loaded[0].phase).toBe('critique')
    expect(JSON.stringify(receipt)).not.toContain('private-instructions')
    const review = routeSkills({mode:'review', intent:'review', freedom:'stable', prompt:'请检查人类感质量'})
    expect(review.reasonCodes).toContain('STYLE_RISK_HIGH')
    const draft = route('按细纲写下一章')
    expect(buildSkillExecutionDigest(draft,'balanced',{availableSkills:skillCatalog}).length).toBeLessThan(1710)
    const frozen = routeSkills({mode:'build',intent:'write',freedom:'stable',prompt:'写下一章',routerVersion:'4.4.0'})
    expect(frozen.selected.every(item => item.version === '4.0.1')).toBe(true)
  })
  it('retains turning points and pays attention to targeted lower priority promises', () => {
    const source = '开'.repeat(350) + '船票已转交' + '尾'.repeat(350)
    const summary = memoryExcerpt(source)
    expect(summary).toContain('船票已转交')
    expect(summary.length).toBeLessThanOrEqual(360)
    const promises = Array.from({length:6}, (_,i) => ({title:'承诺'+i, promise:i===5?'船票属于谁':'旧愿', payoffHorizon:'下卷'}))
    const selected = renderPendingPromises(promises, '这次要交代船票')
    expect(selected).toContain('船票属于谁')
    expect(selected).not.toContain('承诺4')
    expect(promises[0].title).toBe('承诺0')
  })
  it('prefers repeated independent observations, suppresses conflicting measures and keeps critique isolated', () => {
    const one = (rule: string, evidence: string) => ({rules:[{ dimension:'对白' as const, rule, evidence }]})
    const reports = [one('每句约8字','a'),one('每句约4字','b'),one('辩论时先反问','c'),one('辩论时先反问','d')]
    const rules = mergeStyleRules(reports)
    expect(mergeStyleRules([...reports].reverse())).toEqual(rules)
    expect(rules[0].rule).toContain('辩论')
    const style = renderLearnedStyle('样例','private',1,rules)
    expect(draftRhythm(style).target).toBeUndefined()
    expect(draftRhythm(style).cue).not.toContain('每句约')
    expect(sceneStyleDigest(style, '争辩')).not.toContain('每句约')
    expect(sceneStyleDigest(style, '争辩', true)).not.toContain('每句约')
    expect(sceneStyleDigest(style, '争辩')).toContain('先反问')
    const review = sceneStyleDigest(style, '辩论', true)
    expect(review).toContain('先反问')
    expect(review).not.toContain('直接给成稿')
    expect(review).not.toContain('private')
    const large = renderLearnedStyle('例','p',1,Array.from({length:48}, (_,i) => one(i===47?'辩论时先反问':'规则'+i,'依据').rules[0]))
    expect(sceneStyleDigest(large,'辩论')).toContain('先反问')
    expect(sceneStyleDigest(large,'辩论').length).toBeLessThan(large.length)
  })
})
