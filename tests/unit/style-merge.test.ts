import { describe,expect,it } from 'vitest'
import { comparisonWindows, readComparisons, styleQuestions, type WritingRule } from '../../api/lib/agent/style-merge-analysis'
import { resolveStyleChoices } from '../../shared/style-merge'

const dialogue=(rule:string):WritingRule=>({dimension:'对白',rule})
describe('author-directed style decisions',()=>{
  it('deduplicates repeated decisions, keeps related rules together and leaves other writing directions alone',()=>{
    const rules=[dialogue('对白以短句为主。'),dialogue('简短问答。'),dialogue('多用长对白。'),
      {dimension:'人物塑造' as const,rule:'让人物有自己的动作。'}]
    const questions=styleQuestions(rules,['甲','乙','丙','丁'],[[0,2],[2,0]])
    expect(questions).toHaveLength(1)
    expect(questions[0].options.map(o=>o.ids)).toEqual([[0,1],[2]])
    expect([...resolveStyleChoices(questions,[0]).removed]).toEqual([2])
    expect([...resolveStyleChoices(questions,[1]).removed]).toEqual([0,1])
  })
  it('preserves provider conflicts even if one trait is shared, including across categories',()=>{
    const rules=[dialogue('第一人称回忆，只写昨天的事。'),dialogue('第一人称，只能讲眼前发生的事。'),
      {dimension:'叙述视角' as const,rule:'限定在第三人称。'}]
    const questions=styleQuestions(rules,['a','b','c'],[[0,1]])
    expect(questions).toHaveLength(3)
    expect(resolveStyleChoices(questions,[0]).pending).toBe(1)
    expect(resolveStyleChoices(questions,[0,0]).trail).toEqual([0,1])
    expect(resolveStyleChoices(questions,[1,0]).trail).toEqual([0,2])
    expect(resolveStyleChoices(questions,[1,0,0]).removed).toEqual(new Set([0,2]))
  })
  it('does not force a preference when different scenes have separate requirements',()=>{
    expect(styleQuestions([dialogue('争吵时，多用短句'),dialogue('独白时，多用长句')],['a','b'],[])).toEqual([])
  })
  it('validates exact numbered pairs and compares across long input windows',()=>{
    expect(readComparisons('{"conflicts":[["1","3"]]}',[0,2])).toEqual([[0,2]])
    expect(()=>readComparisons('[[1,2]]',[0,2])).toThrow()
    expect(()=>readComparisons('[[1,1]]',[0,1])).toThrow()
    expect(()=>readComparisons('错误',[0,2])).toThrow()
    const rows=Array.from({length:36},(_,i)=>dialogue('细节'.repeat(115)+i))
    const windows=comparisonWindows(rows)
    expect(windows.length).toBeGreaterThan(1)
    for(const i of rows.keys())for(const j of rows.keys()) expect(windows.some(w=>w.includes(i)&&w.includes(j))).toBe(true)
  })
})
