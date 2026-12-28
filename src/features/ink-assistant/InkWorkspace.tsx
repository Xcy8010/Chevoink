import { lazy, Suspense, useLayoutEffect } from 'react'
import { useInk, type InkSessionState } from './ink-context'
import { InkWindowControls, type InkWorkspaceModes } from './ink-window-settings'

const Chat = lazy(() => import('./InkChat'))
const Guide = lazy(() => import('./InkGuide'))

type Props = { onOpen: () => void; onSettings: () => void; sessionId?: string; workspace?: InkWorkspaceModes
  onFollow?: NonNullable<InkSessionState['binding']['current']>['follow'] }
export function InkWorkspace({ onOpen, onSettings, sessionId, workspace, onFollow }: Props) {
  const ink = useInk()
  const binding = ink?.binding
  useLayoutEffect(() => {
    if (!binding) return
    const hooks = { open: onOpen, settings: onSettings, sessionId, follow: onFollow }
    binding.current = hooks
    return () => { if (binding.current === hooks) binding.current = null }
  }, [binding, onOpen, onSettings, sessionId, onFollow])
  const controls = binding && workspace && <InkWindowControls binding={binding} source={workspace}/>
  if (!ink?.full) return controls ?? null
  return <>{controls}<div id="ink-studio-outlet" className="absolute inset-0 z-10 overflow-hidden bg-[var(--studio-canvas)]">
    <Suspense fallback={null}>
      {ink.identity?.profile ? <Chat key={ink.owner}/> : ink.identity ? <Guide key={ink.owner}/> :
        ink.failed ? <div className="flex h-full items-center justify-center gap-3 text-sm">
          现在连不上小墨。<button type="button" className="underline" onClick={() => ink.refresh()}>重新连接</button>
        </div> : null}
    </Suspense>
  </div></>
}
