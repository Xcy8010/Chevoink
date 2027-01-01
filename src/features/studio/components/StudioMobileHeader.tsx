import { FoldAction } from '../mobile/FoldActions'
import {BookOpen as CurrentBook,SlidersHorizontal as WorkMenu} from 'lucide-react'
import { ArrowLeft as ChevronLeft, LogOut } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useNativeSystemSurface } from '@/lib/useNativeSystemSurface'
import type { MobileView } from '../types'

type Props = {
  work?:{title:string;busy:boolean;open:(target:'manage'|'metadata')=>void}
  view: MobileView
  systemSurface?: boolean
  onBack: () => void
  backLabel?: string
  onExit: () => void
}

const titles = {
  chapters: '卷章', cover: '封面工坊', meta: '作品设置', memory: '小说关系网', context: '记忆', skills: '作品技能',
} as const

export default function StudioMobileHeader({ work, view, systemSurface = true, onBack, onExit, backLabel = '返回工作台' }: Props) {
  const systemSurfaceRef = useNativeSystemSurface<HTMLElement>()
  const primary = view === 'assistant' || view === 'editor'
  const iconClass = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)] motion-reduce:transition-none'
  const buttonClass = cn(iconClass, 'hover:bg-[var(--surface-muted)] active:bg-[var(--surface-muted)]')
  return (
    <header ref={systemSurface ? systemSurfaceRef : undefined} data-studio-region="mobile-header" className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--app-bg)] pl-[max(8px,var(--safe-left,0px))] pr-[max(8px,var(--safe-right,0px))] pt-[var(--safe-top,0px)]">
      <div className="grid h-14 grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2">
        {primary ? <span aria-hidden="true" /> : (
          <button type="button" data-studio-mobile-primary-control aria-label={backLabel} onClick={onBack} className={buttonClass}><ChevronLeft className="h-5 w-5" /></button>
        )}
        {work&&view==='editor'?<>
          <button type="button" className="ink-current-book" disabled={work.busy}
             aria-label={'管理作品「'+work.title+'」'} onClick={()=>work.open('metadata')}>
            <CurrentBook aria-hidden="true"/><bdi>{work.title}</bdi>
          </button>
          <FoldAction page="editor"><button type="button" className="ink-round ink-work-menu" disabled={work.busy}
             aria-label="作品操作" onClick={()=>work.open('manage')}><WorkMenu aria-hidden="true"/></button></FoldAction>
        </>:primary ? <span aria-hidden="true" /> : <h1 className="min-w-0 truncate text-center text-sm font-semibold text-[var(--text-primary)]">{titles[view]}</h1>}
        {!work&&<><div data-pocket-actions="" className="pocket-actions"/><button type="button" aria-label="退出创作区" title="退出创作区" onClick={onExit} className={buttonClass}><LogOut className="h-5 w-5" /></button></>}
      </div>
    </header>
  )
}
