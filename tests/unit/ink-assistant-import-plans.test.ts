import { describe, expect, it } from 'vitest'
import { planLinkFields } from '../../api/lib/agent/novel-plan-contract.js'
import { routeImportContent } from '../../api/lib/novel-import/content-routing.js'
import { splitText } from '../../api/lib/novel-import/parsers/text.js'
import { importPlans } from '../../api/lib/novel-import/plan-links.js'

const detail = { title: '第1章 细纲', content: '写明信号来源。' }
const outline = { title: '全书大纲', content: '一封迟来的信。' }
describe('混合导入的计划关联', () => {
  it('recognizes the compact chapter detail heading used in plain text', () => {
    const routed = routeImportContent(splitText('第一章细纲\n港口停电。\n第一章 余晖\n灯灭了。', '稿件.txt'))
    expect(routed.plans?.map(p => p.title)).toEqual(['第一章细纲'])
  })
  it('routes plaintext planning, cards and narrative separately, binds a detail to its actual imported draft', () => {
    const routed = routeImportContent(splitText('全书大纲\n等待潮汐。\n第一章 细纲\n先听钟声。\n人物卡：阿岚\n报务员。\n第一章 秘密计划\n钟响了。', '港口.txt'))
    expect(routed.plans?.map(p => p.title)).toEqual(['全书大纲', '第一章 细纲'])
    expect(routed.memories?.map(card => card.title)).toEqual(['阿岚'])
    const [chapter] = routed.volumes[0].chapters
    expect(chapter.title).toBe('第一章 秘密计划')
    const imported = { id: 'new', orderIndex: 4, title: '秘密计划', content: chapter.content }
    const plans = importPlans('job', routed.plans!, [], true, [{ title: '正文', chapters: [{ ...chapter, source: { filename: '港口.txt' } }] }],
      [imported], [{ id: 'original', orderIndex: 1 }, imported])
    const [parent, child] = plans
    expect(planLinkFields(child, plans)).toMatchObject({ planKind: 'detail', reviewState: 'current',
      parentPlanId: parent.id, target: { kind: 'chapter', chapterId: 'new' } })
    parent.content += '新版本'
    expect(planLinkFields(child, plans).reviewState).toBe('stale')
  })

  it('resolves reverse order, future targets and collisions without replacing a same-named typed plan', () => {
    const existing = [{ id: 'kept', title: outline.title, metadata: { planKind: 'outline', planOrder: 9 } }]
    const plans = importPlans('job', [detail, outline], existing, false, [], [], [])
    const [chapter, parent] = plans
    expect(parent).toMatchObject({ replace: false, title: '全书大纲（导入）', metadata: { planOrder: 11 } })
    expect(planLinkFields(chapter, plans)).toMatchObject({ parentPlanId: parent.id, reviewState: 'current',
      target: { kind: 'future', targetOrderIndex: 1 } })
  })

  it('leaves ambiguous parents and chapter ranges unbound', () => {
    const plans = importPlans('job', [outline, { ...outline, title: '副线大纲' },
      { ...detail, title: '细纲 第一章至第三章' }, { ...detail, content: '父大纲：副线大纲\n进港。' }], [], true, [], [], [{ id: 'c', orderIndex: 1 }])
    expect(planLinkFields(plans[2], plans)).toMatchObject({ parentPlanId: null, target: null, reviewState: 'unlinked' })
    expect(planLinkFields(plans[3], plans)).toMatchObject({ parentPlanId: plans[1].id, target: { kind: 'chapter', chapterId: 'c' } })
  })
})
