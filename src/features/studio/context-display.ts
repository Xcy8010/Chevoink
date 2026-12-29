import type { ContextRef } from '../../../shared/contracts/context-refs'
import type { AgentUIMessage } from '../../../shared/contracts/agent-events'

type Label = NonNullable<AgentUIMessage['contextLabels']>[number]
export const contextTypes:Record<Label['kind'],string> = {create_skill:'创建技能',create_style:'创建文笔',skill:'技能',style:'文笔',subagent:'子 Agent',web:'联网思考',novel:'作品',published:'站内作品',tool:'工具',chapter:'章节',catalog:'目录',plan:'计划',memory:'记忆'}

// Names belong to the local preview, not the wire contract. Identity is
// limited to the actual submitted object, never an id shared across users.
const localNames = new WeakMap<ContextRef,string>()
export function rememberLabel(ref:ContextRef,name:string) { localNames.set(ref,name) }
export function localContextLabels(refs?:ContextRef[]) {
  return refs?.length ? refs.map(ref=>({kind:ref.kind,offset:ref.offset,name:localNames.get(ref)??contextTypes[ref.kind]})) : undefined
}

export function contextName({kind,name}:Pick<Label,'kind'|'name'>) {
  return kind==='subagent'?'@'+name.replace(/^@+/u,''):name
}

export function contextIcon(kind:Label['kind']){
  return kind==='web'?'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M2 12h20M12 2C5 10 8 18 12 22C16 18 19 10 12 2':
      kind==='subagent'?'M4 22v-4a8 6 0 0 1 16 0v4M8 6a4 4 0 1 0 8 0a4 4 0 1 0-8 0':
      kind==='style'||kind==='create_style'?'M3 21l3-7L18 2l4 4L10 18Z M15 5l4 4':
      kind==='create_skill'||kind==='skill'||kind==='tool'?'M11 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z':
      'M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3ZM12 6v15'
}

// Legacy excerpts may have a private header removed for display. Only
// positions in the unchanged suffix can safely be re-based.
export function contextFragments(text:string,labels?:Label[],display=text):(string|Label)[] {
  if(!labels?.length)return [display]
  const result:(string|Label)[]=[]
  let cursor=0
  for(const label of [...labels].sort((a,b)=>a.offset-b.offset)){
    const {kind,name,offset}=label
    const index=offset+display.length-text.length
    if(!Object.prototype.hasOwnProperty.call(contextTypes,kind)||typeof name!=='string'||!name.trim()||
      !Number.isInteger(offset)||offset<0||offset>text.length||index<cursor||
      /[\uD800-\uDBFF]/u.test(text[offset-1])&&/[\uDC00-\uDFFF]/u.test(text[offset])||
      text!==display&&text.slice(offset)!==display.slice(index))continue
    if(index>cursor)result.push(display.slice(cursor,index))
    result.push({kind,name,offset})
    cursor=index
  }
  if(cursor<display.length)result.push(display.slice(cursor))
  return result
}

export function labeledMessage(doc:Document,text:string,labels:Label[]) {
  const body=doc.createElement('div')
  body.className='content ink-verbatim'
  for(const part of contextFragments(text,labels)){
    if(typeof part==='string'){body.append(part);continue}
    const chip=doc.createElement('span')
    chip.className='context-label'
    const icon=doc.createElementNS('http://www.w3.org/2000/svg','svg')
    icon.setAttribute('viewBox','0 0 24 24')
    icon.setAttribute('aria-hidden','true')
    const path=doc.createElementNS(icon.namespaceURI,'path')
    path.setAttribute('d',contextIcon(part.kind))
    icon.append(path)
    chip.append(icon,contextName(part))
    body.append(chip)
  }
  return body
}
