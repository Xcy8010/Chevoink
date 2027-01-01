import { SlidingFilters } from '@/features/studio/Handheld'
import MemoryGraph from '../../components/MemoryGraph'
import { useEffect, useState } from 'react'
import AgentContextPanel from './AgentContextPanel'
import AgentMemoryCards from './AgentMemoryCards'
import { isRunActive, memorySpotlightMatches, useAgentStore } from '../agentStore'
import { useShellStore } from '@/store/useShellStore'

type Props = {
  pocket?: boolean
  withGraph?: boolean
  initialGraph?: boolean
  sessionId: string | null
  novelId: string
  active?: boolean
  /** 外层已有滚动容器（如移动端视图）时传 false，避免双滚动条 */
  scrollable?: boolean
  onOpenDetail?: () => void
}

/**
 * 「记忆」总合面板：上半是当前任务的会话上下文（占用/压缩/检查点），
 * 下半是整部作品的创作记忆卡片轨。单一滚动容器，不做嵌套滚动。
 */
export default function AgentMemoryCenter({ pocket,withGraph,initialGraph,sessionId, novelId, active: workspaceActive = false, scrollable = true, onOpenDetail }: Props) {
  const userId = useShellStore(state => state.sessionUser?.id)
  const streamActive = useAgentStore(state => Boolean(sessionId && state.activeSessionId === sessionId && isRunActive(state.phase)))
  const active = workspaceActive || streamActive
  const [tab,turn]=useState(initialGraph?'关系网':'创作记忆')
  const spotlight = useAgentStore(state => state.memorySpotlight)
  useEffect(() => {
    if (pocket && spotlight?.scope && Date.now() - spotlight.nonce <= 8000 &&
        memorySpotlightMatches(spotlight, userId, novelId, sessionId)) turn('创作记忆')
  }, [pocket, spotlight, userId, novelId, sessionId])
  if(pocket)return <section className="ink-knowledge">
    <SlidingFilters name="记忆视图" value={tab} change={turn} labels={['创作记忆',...(withGraph?['关系网']:[]),'上下文']}/>
    <div className="ink-knowledge-pane" data-tab={tab} key={tab}>
     {tab==='关系网'&&withGraph?<MemoryGraph novelId={novelId} active={active}/>:
       tab==='上下文'?<AgentContextPanel key={JSON.stringify([userId, novelId, sessionId])} userId={userId} novelId={novelId} sessionId={sessionId} active={active} scrollable={true} onOpenDetail={onOpenDetail}/>:
       <AgentMemoryCards pocket novelId={novelId} sessionId={sessionId} active={active}/>}
    </div>
  </section>
  return (
    <div className={scrollable ? 'h-full overflow-y-auto' : ''}>
      <AgentContextPanel key={JSON.stringify([userId, novelId, sessionId])} userId={userId} novelId={novelId} sessionId={sessionId} active={active} scrollable={false} onOpenDetail={onOpenDetail} />
      <div className="mx-4 border-t border-[var(--border-subtle)]" />
      <AgentMemoryCards novelId={novelId} sessionId={sessionId} active={active} />
    </div>
  )
}
