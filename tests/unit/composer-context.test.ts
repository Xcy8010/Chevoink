import {describe,it,expect} from 'vitest'
import {contextChip,prepareContext,querySelection} from '@/features/studio/composer-context'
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
    expect(prepareContext(doc,null)).toMatchObject({refs:[{offset:2,id:'one'}]})
  })
  it('offsets a public query beyond quoted private text, keeping the exact UTF16 selection',()=>{
    const doc={draft:'  私稿😊问题。保密',references:[
      {...skill,context:undefined,id:'plan',kind:'plan' as const,offset:1,text:'未公开计划'},
      {...skill,context:undefined,id:'quote',excerpt:true,text:'未公开选文'}
    ]}
    const span={start:7,end:10}
    const range=querySelection(doc,span)
    const next=replaceSpan(doc,{start:7,end:7},web)
    const result=prepareContext(next,range)
    if('error' in result)throw Error(result.error)
    expect(result.question).toBe('问题。')
    expect(result.prompt).toContain('未公开选文')
    expect(result.prompt).toContain('未公开计划')
    expect(validContextRefs(result.prompt,result.refs)).toBe(true)
    const [item]=result.refs
    expect(result.prompt.slice(item.start,item.end)).toBe('问题。')
    expect(prepareContext({...next,draft:next.draft+'新内容'},range)).toHaveProperty('error')
  })
  it('never infers a query from surrounding text, other chips, or an empty selection',()=>{
    const doc={draft:'机密',references:[web]}
    expect(prepareContext(doc,null)).toHaveProperty('error')
    expect(prepareContext(doc,{before:'',after:'机密'})).toHaveProperty('error')
    expect(querySelection(doc,{start:0,end:2})).toBeNull()
    expect(prepareContext({...doc,draft:'单独问题机密'},{before:'',after:'机密'})).toMatchObject({question:'单独问题'})
  })
})
