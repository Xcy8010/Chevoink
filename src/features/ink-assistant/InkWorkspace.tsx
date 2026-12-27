import { lazy, Suspense, useLayoutEffect } from 'react'
import { useInk } from './ink-context'

const Chat = lazy(() => import('./InkChat'))
const Guide = lazy(() => import('./InkGuide'))

export function InkWorkspace({ onOpen, onSettings, sessionId }: { onOpen: () => void; onSettings: () => void; sessionId?: string }) {
  const ink = useInk()
  const binding = ink?.binding
  useLayoutEffect(() => {
    if (!binding) return
    const hooks = { open: onOpen, settings: onSettings, sessionId }
    binding.current = hooks
    return () => { if (binding.current === hooks) binding.current = null }
  }, [binding, onOpen, onSettings, sessionId])
  if (!ink?.full) return null
  return <div id="ink-studio-outlet" className="absolute inset-0 z-10 overflow-hidden bg-[var(--studio-canvas)]">
    <Suspense fallback={null}>
      {ink.identity?.profile ? <Chat key={ink.owner}/> : ink.identity ? <Guide key={ink.owner}/> :
        ink.failed ? <div className="flex h-full items-center justify-center gap-3 text-sm">
          现在连不上小墨。<button type="button" className="underline" onClick={() => ink.refresh()}>重新连接</button>
        </div> : null}
    </Suspense>
  </div>
}
