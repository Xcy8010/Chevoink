// Pure text offsets remain UTF-16; an inline reference occupies one additional
// editing position. This distinguishes either side of successive chips.
export type Atom = { id:string; offset:number; excerpt?:boolean }
export type DocumentWithAtoms<T extends Atom> = {draft:string; references:T[]}
export type Span = {start:number; end:number}
export type ComposerField = HTMLDivElement | HTMLTextAreaElement

export function positions<T extends Atom>({references}:DocumentWithAtoms<T>) {
  return references.filter(r=>!r.excerpt).sort((a,b)=>a.offset-b.offset)
    .map((item,i)=>({item,at:item.offset+i}))
}

export function atomText<T extends Atom>(doc:DocumentWithAtoms<T>) {
  let text = doc.draft
  for(const {at} of positions(doc)) text = text.slice(0,at)+'\uFFFC'+text.slice(at)
  return text
}

export function replaceSpan<T extends Atom>(doc:DocumentWithAtoms<T>, span:Span, insert:string|T) {
  const atoms = positions(doc)
  const before = atoms.filter(a=>a.at<span.start)
  const after = atoms.filter(a=>a.at>=span.end)
  const start = span.start-before.length
  const end = span.end-(atoms.length-after.length)
  const text = typeof insert==='string'?insert:''
  const draft = doc.draft.slice(0,start)+text+doc.draft.slice(end)
  const left = before.map(a=>a.item)
  const right = after.map(a=>({...a.item, offset:a.item.offset+text.length-(end-start)}))
  const references = [...doc.references.filter(r=>r.excerpt),...left,
    ...(typeof insert==='string'?[]:[{...insert,offset:start}]),...right]
  return {draft,references,caret:span.start+(typeof insert==='string'?text.length:1)}
}

export function editorSelection(field:HTMLDivElement) {
  const root = field.getRootNode() as Node & {getSelection?:()=>Selection|null}
  return root.getSelection?.() ?? window.getSelection()
}

function size(node:Node) {
  if (node instanceof HTMLElement && node.dataset.composerReference) return 1
  if (node instanceof HTMLBRElement) return node.hasAttribute('data-caret-tail')?0:1
  return node.textContent?.length ?? 0
}

export function selectedSpan(field:ComposerField, fallback:number):Span {
  if (field instanceof HTMLTextAreaElement) return {start:field.selectionStart,end:field.selectionEnd}
  const selection = editorSelection(field)
  if (!selection?.rangeCount || !field.contains(selection.anchorNode) || !field.contains(selection.focusNode))
    return {start:fallback,end:fallback}
  const range = selection.getRangeAt(0)
  function offset(node:Node, index:number) {
    const prefix = document.createRange()
    prefix.selectNodeContents(field)
    prefix.setEnd(node,index)
    return Math.min(fallback, Array.from(prefix.cloneContents().childNodes).reduce((sum,n)=>sum+size(n),0))
  }
  return {start:offset(range.startContainer,range.startOffset),end:offset(range.endContainer,range.endOffset)}
}

export function restoreSpan(field:ComposerField, {start,end}:Span) {
  field.focus({preventScroll:true})
  if (field instanceof HTMLTextAreaElement) {
    field.setSelectionRange(start,end)
    return
  }
  function point(position:number):[Node,number] {
    let index = 0
    for (const node of Array.from(field.childNodes)) {
      if (position===0) return [field,index]
      const length = size(node)
      if (node.nodeType===Node.TEXT_NODE && position<=length) return [node,position]
      position-=length
      index++
    }
    return [field,index]
  }
  const selection = editorSelection(field)
  const range = document.createRange()
  range.setStart(...point(start))
  range.setEnd(...point(end))
  selection?.removeAllRanges()
  selection?.addRange(range)
}
