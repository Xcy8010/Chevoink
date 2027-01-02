import {describe,it,expect} from 'vitest'
import {contextChip,prepareContext} from '@/features/studio/composer-context'
import {atomText,replaceSpan} from '@/features/studio/composer-atoms'
import {validContextRefs} from '../../shared/contracts/context-refs'

describe('inline context positions',()=>{
  const skill=contextChip({kind:'skill',id:'one',name:'场景描写',version:'1'})
  const web=contextChip({kind:'web',id:'web',name:'联网思考'})
  it('replaces a selection without losing spaces or adjacent atoms',()=>{
    const doc={draft:'😊  甲乙',references:[{...skill,offset:2}]}
    const next=replaceSpan(doc,{start:3,end:5},web)
    expect(atomText(next)).toBe('😊\uFFFC\uFFFC甲乙')
    expect(next.caret).toBe(4)
    expect(replaceSpan(next,{start:3,end:4},'').references).toEqual(doc.references)
    expect(prepareContext(doc)).toMatchObject({refs:[{offset:2,id:'one'}]})
  })
  it('marks the task without publishing the selection, surrounding text or a later edit',()=>{
    for(const draft of ['试试','未公开的稿件😊，请核对资料。','稿'.repeat(300)]) {
      const {refs,prompt}=prepareContext({draft,references:[web]})
      expect(prompt).toBe(draft)
      expect(refs).toEqual([{kind:'web',id:'web-task',offset:0}])
      expect(validContextRefs(prompt,refs)).toBe(true)
      expect(validContextRefs(prompt,[{...refs[0],start:0,end:1}])).toBe(false)
      expect(validContextRefs(prompt,[{...refs[0],id:'web'}])).toBe(false)
    }
  })
})
