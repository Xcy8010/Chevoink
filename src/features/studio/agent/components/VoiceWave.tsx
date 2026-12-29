import { useLayoutEffect, useRef, useState } from 'react'

export function VoiceWave({levels}:{levels:number[]}) {
  const host = useRef<HTMLDivElement>(null)
  const [width,setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!host.current || typeof ResizeObserver==='undefined') return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])
  const count = width ? Math.max(1,Math.floor(width/5)) : levels.length
  return <div role="img" ref={host} aria-label="实时麦克风音量"
    style={{minWidth:0,flex:1,display:'flex',height:30,alignItems:'center',justifyContent:'space-around',overflow:'hidden',
      maskImage:'linear-gradient(to right,transparent,#000 12%,#000 88%,transparent)'}}>
    {Array.from({length:count}, (_,i) => {
      const source = i*(levels.length-1)/Math.max(count-1,1)
      const left = Math.floor(source)
      const a = levels[left] ?? 0
      const level = Math.min(1,Math.max(0,a + ((levels[left+1] ?? a)-a)*(source-left)))
      return <span key={i} data-level={level} style={{width:2,height:2+level*28,opacity:.38+level*.62,
        borderRadius:2,background:'currentColor'}}/>
    })}
  </div>
}
