import {useEffect, useState} from 'react'

// Keep the greeting on the device clock. The second line stays stable during a
// visit, including when draft text, usage or suggestions are re-rendered.
const periods = [
  [5, '夜深了', '有什么灵感想记下来？'],
  [9, '早上好！', '今天想写点什么？'],
  [11, '上午好！', '我们先从哪里开始呢？'],
  [14, '中午好！', '有什么新想法？'],
  [18, '下午好！', '今天想写点什么？'],
  [23, '晚上好！', '今晚想写点什么？'],
  [24, '夜深了', '有什么灵感想记下来？'],
] as const

export function studioTime(now:Date) {
  return periods.find(([until])=>now.getHours()<until) ?? periods[0]
}

export function useStudioGreeting(){
  const [slot,set] = useState(()=>studioTime(new Date()))
  useEffect(()=>{
    let timer:number|undefined
    function sync(){
      window.clearTimeout(timer)
      if(document.visibilityState==='hidden')return
      const now=new Date()
      set(studioTime(now))
      // Re-read at each minute boundary to follow clock and time zone changes.
      timer=window.setTimeout(sync,60_000-now.getSeconds()*1000-now.getMilliseconds()+10)
    }
    sync()
    window.addEventListener('pageshow',sync)
    window.addEventListener('focus',sync)
    document.addEventListener('visibilitychange',sync)
    return ()=>{
      window.clearTimeout(timer)
      window.removeEventListener('pageshow',sync)
      window.removeEventListener('focus',sync)
      document.removeEventListener('visibilitychange',sync)
    }
  },[])
  return {greeting:slot[1],prompt:slot[2]}
}
