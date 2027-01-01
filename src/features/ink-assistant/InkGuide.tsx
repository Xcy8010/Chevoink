import { useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { useInk } from './ink-context'
import { command, inkApi } from './ink-client'
import { lookForSkin } from './motion/skins'
import { welcome, type TourState } from './motion/welcome.js'
import type { InkCommand } from '../../../shared/contracts/ink-assistant'

export default function InkGuide() {
  const state = useInk()!
  const latest = useRef(state)
  latest.current = state
  const { owner, identity } = state
  const epoch = identity?.epoch
  const [failure, setFailure] = useState('')
  const [attempt, retry] = useState(0)
  const draft = useRef<InkCommand>()
  const navigate = useNavigate()
  const go = useRef(navigate)
  go.current = navigate
  useLayoutEffect(() => {
    if (epoch === undefined) return
    const ctl = new AbortController()
    const { signal } = ctl
    const key = 'chevoink:ink:tour:' + owner
    function checkpoint(progress: TourState) {
      try { sessionStorage.setItem(key, JSON.stringify(progress)) } catch { /* optional */ }
    }
    async function introduce(epoch: number) {
      const { access } = await inkApi.access(signal)
      if (signal.aborted) return
      if (access === 'unavailable') { setFailure('这个账号暂时无法领养小墨，请检查账号状态。'); return }
      if (!draft.current) {
        let progress: TourState | undefined
        try {
          const item = JSON.parse(sessionStorage.getItem(key) || 'null')
          if (item && [0,1,2,3,4,5,6,8,9].includes(item.step) && typeof item.name === 'string' &&
              item.name.length <= 24 && lookForSkin(item.skin)) progress = item
        } catch { /* resume at welcome */ }
        if (progress?.step === 6 && access === 'included') progress.step = 8
        const result = await welcome({ name: progress?.name || '小墨', skin: progress?.skin ?? 0,
          paid: access === 'included', desktop: isWindowsDesktopApp(), progress, signal, checkpoint })
        if (signal.aborted || 'suspended' in result) return
        if ('plans' in result) {
          checkpoint(result.progress)
          go.current('/plan?from=companion' + (innerWidth < 850 ? '&select=plus' : ''))
          return
        }
        draft.current = command(epoch, { kind: 'adopt', look: lookForSkin(result.skin) ?? 'ink', name: result.name })
      }
      await inkApi.execute(draft.current)
      const view = await inkApi.view(signal)
      if (signal.aborted) return
      if (!view.profile) { setFailure('还没确认领养成功。你选的名字和形象都留着。'); return }
      try { sessionStorage.removeItem(key) } catch { /* optional */ }
      latest.current.setPet({ show: true })
      latest.current.updated(view)
      latest.current.refresh(true)
    }
    void introduce(epoch).catch(() => {
      if (!signal.aborted) setFailure('暂时没能连上小墨，请稍后再试。')
    })
    return () => ctl.abort()
  }, [epoch, owner, attempt])
  return failure ? <div className="flex h-full items-center justify-center gap-3 text-sm">{failure}
    <button type="button" className="underline" onClick={() => { setFailure(''); retry(n => n + 1) }}>再试一次</button>
  </div> : null
}
