import {rememberLabel} from './context-display'
import type { ContextRef, ContextRefOption } from '../../../shared/contracts/context-refs'
import type { ComposerReference } from './agent/agentStore'
import { composeMessage } from './agent/composer-content'
import { positions, type DocumentWithAtoms } from './composer-atoms'

export type ContextDocument = DocumentWithAtoms<ComposerReference>
export function contextChip(option:ContextRefOption):ComposerReference {
  const {kind,id,name,novelId,version} = option
  return {id:'ctx:'+JSON.stringify([kind,novelId,id]),name,kind:'agent',startLine:0,endLine:0,text:'',offset:0,
    context:{kind,id,name,novelId,version}}
}

export function prepareContext(doc:ContextDocument) {
  const {prompt,mapOffset}=composeMessage(doc.draft,doc.references)
  const refs:ContextRef[]=[]
  for(const {item} of positions(doc)) {
    if (!item.context) continue
    const {kind,id,version,novelId}=item.context
    const ref:ContextRef={kind,id,version,novelId,offset:mapOffset(item.offset)}
    if(kind==='web') ref.id='web-task'
    rememberLabel(ref,item.context.name)
    refs.push(ref)
  }
  return {refs,prompt}
}
