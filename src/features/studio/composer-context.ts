import {rememberLabel} from './context-display'
import type { ContextRef, ContextRefOption } from '../../../shared/contracts/context-refs'
import { PUBLIC_WEB_QUESTION_LIMIT } from '../../../shared/contracts/public-web-research'
import type { ComposerReference } from './agent/agentStore'
import { composeMessage } from './agent/composer-content'
import { positions, type Span, type DocumentWithAtoms } from './composer-atoms'

export type ContextDocument = DocumentWithAtoms<ComposerReference>
export type SearchSelection = { before:string; after:string; selected?:string }
export function contextChip(option:ContextRefOption):ComposerReference {
  const {kind,id,name,novelId,version} = option
  return {id:'ctx:'+JSON.stringify([kind,novelId,id]),name,kind:'agent',startLine:0,endLine:0,text:'',offset:0,
    context:{kind,id,name,novelId,version}}
}

// A user-selected query travels separately from the prompt. A new unselected
// marker only admits text typed in the gap, never the old surrounding draft.
export function querySelection(doc:ContextDocument, span:Span):SearchSelection|null {
  const atoms=positions(doc)
  if (atoms.some(a=>a.at>=span.start&&a.at<span.end)) return null
  const left=atoms.filter(a=>a.at<span.start).length
  const start=span.start-left, end=span.end-left
  return {before:doc.draft.slice(0,start),after:doc.draft.slice(end),selected:doc.draft.slice(start,end)||undefined}
}

export function prepareContext(doc:ContextDocument, search:SearchSelection|null) {
  const {prompt,mapOffset}=composeMessage(doc.draft,doc.references)
  const refs:ContextRef[]=[]
  let question:string|undefined
  for(const {item} of positions(doc)) {
    if (!item.context) continue
    const {kind,id,version,novelId}=item.context
    const ref:ContextRef={kind,id,version,novelId,offset:mapOffset(item.offset)}
    if(kind==='web'){
      const fail={error:'请在输入框中选中要公开检索的短问题，再点「联网思考」确认范围。'}
      if(!search || !doc.draft.startsWith(search.before) || !doc.draft.endsWith(search.after))return fail
      const from=search.before.length,to=doc.draft.length-search.after.length
      const text=doc.draft.slice(from,to)
      if(!text.trim() || text.trim().length>PUBLIC_WEB_QUESTION_LIMIT ||
        (search.selected!==undefined && search.selected!==text) ||
        doc.references.some(r=>!r.excerpt && r!==item && r.offset>=from && r.offset<to))return fail
      question=text.trim()
      const start=mapOffset(from+text.length-text.trimStart().length)
      const end=mapOffset(to-(text.length-text.trimEnd().length),true)
      if(prompt.slice(start,end)!==question)return fail
      Object.assign(ref,{start,end})
    }
    rememberLabel(ref,item.context.name)
    refs.push(ref)
  }
  return {refs,question,prompt}
}
