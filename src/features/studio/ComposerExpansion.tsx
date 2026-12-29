import { Maximize2, Minimize2 } from 'lucide-react'

export function ComposerExpansion({expanded,toggle,className}:{
  expanded:boolean; toggle:()=>void; className:string
}) {
  return <button type="button" className={className} aria-expanded={expanded} aria-label={expanded?'收起输入框':'展开输入框'}
    onPointerDown={event=>event.preventDefault()} onMouseDown={event=>event.preventDefault()} onClick={toggle}>
    {expanded?<Minimize2 aria-hidden/>:<Maximize2 aria-hidden/>}
  </button>
}
