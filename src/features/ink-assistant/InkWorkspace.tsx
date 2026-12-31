import { lazyPage } from '@/app/lazy-page'
import type { InkSituation } from '../../../shared/contracts/ink-assistant'
import { Suspense, useLayoutEffect } from 'react'
import { useInk, type InkSessionState } from './ink-context'
import { InkWindowControls, type InkWorkspaceModes } from './ink-window-settings'

const Chat = lazyPage(() => import('./InkChat'))
const Guide = lazyPage(() => import('./InkGuide'))

type Props = { chapter?: InkSituation['chapter']; setting?: string; phone?:boolean; prewarm?: boolean; onOpen: () => void; onSettings: () => void; sessionId?: string; workspace?: InkWorkspaceModes
  onFollow?: NonNullable<InkSessionState['binding']['current']>['follow'] }
export function InkWorkspace({ chapter, setting, phone, onOpen, onSettings, sessionId, workspace, onFollow, prewarm }: Props) {
  const ink = useInk()
  const binding = ink?.binding
  // A backdrop restored for navigation does not identify the author's
  // current session, chapter, selection or editable task settings.
  const current = !ink?.full && !!ink?.novelId && (!workspace || workspace.novelId === ink.novelId && workspace.owner === ink.owner)
  const task = current && (!workspace || workspace.ready && workspace.sessionId === sessionId) ? sessionId : undefined
  useLayoutEffect(() => {
    if (!binding) return
    const hooks = { open: onOpen, settings: onSettings, follow: onFollow,
      ...(current && { sessionId: task, chapter, setting }) }
    binding.current = hooks
    return () => { if (binding.current === hooks) binding.current = null }
  }, [binding, current, onOpen, onSettings, task, chapter, setting, onFollow])
  const controls = current && binding && workspace && <InkWindowControls binding={binding} source={workspace}/>
  const parked = !!prewarm && !ink?.full && !!ink?.identity?.profile && !ink.mini
  if (!ink || !ink.full && !parked) return controls ?? null
  return <>{controls}<div id="ink-studio-outlet" data-pocket-parked={parked ? '' : undefined} ref={node => { if (node) node.inert = parked }} aria-hidden={parked || undefined} className="absolute inset-0 z-10 overflow-hidden bg-[var(--studio-canvas)]">
    <Suspense fallback={null}>
      {ink.identity?.profile ? <Chat key={ink.owner} phone={phone} parked={parked}/> : ink.identity ? <Guide key={ink.owner}/> :
        ink.failed ? <div className="flex h-full items-center justify-center gap-3 text-sm">
          现在连不上小墨。<button type="button" className="underline" onClick={() => ink.refresh()}>重新连接</button>
        </div> : null}
    </Suspense>
  </div></>
}
