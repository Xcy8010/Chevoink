import {BookOpen as CurrentBook,SlidersHorizontal as WorkMenu} from 'lucide-react'
import { ArrowLeft as ChevronLeft, LogOut, Menu } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useNativeSystemSurface } from '@/lib/useNativeSystemSurface'
import type { MobileView } from '../types'

type Props = {
  work?:{title:string;busy:boolean;open:(target:'manage'|'metadata')=>void}
  view: MobileView
  sharedNavigation?: boolean
  navigationOpen: boolean
  animatedTabs?: boolean
  systemSurface?: boolean
  onOpenNavigation: () => void
  onSelectView: (view: 'assistant' | 'editor' | 'chapters') => void
  onBack: () => void
  backLabel?: string
  onExit: () => void
}

const titles = {
  chapters: '卷章', cover: '封面工坊', meta: '作品设置', memory: '小说关系网', context: '记忆', skills: '作品技能',
} as const

export default function StudioMobileHeader({ work, view, sharedNavigation, navigationOpen, animatedTabs = false, systemSurface = true, onOpenNavigation, onSelectView, onBack, onExit, backLabel = '返回工作台' }: Props) {
  const systemSurfaceRef = useNativeSystemSurface<HTMLElement>()
  const primary = view === 'assistant' || view === 'editor'
  const iconClass = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)] motion-reduce:transition-none'
  const buttonClass = cn(iconClass, 'hover:bg-[var(--surface-muted)] active:bg-[var(--surface-muted)]')
  return (
    <header ref={systemSurface ? systemSurfaceRef : undefined} data-studio-region="mobile-header" className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--app-bg)] pl-[max(8px,var(--safe-left,0px))] pr-[max(8px,var(--safe-right,0px))] pt-[var(--safe-top,0px)]">
      <div className="grid h-14 grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2">
        {primary && sharedNavigation ? <span aria-hidden="true" /> : primary ? (
          <button type="button" data-studio-mobile-primary-control aria-label="打开创作区导航" aria-expanded={navigationOpen} aria-controls="studio-mobile-navigation" onClick={onOpenNavigation} className={cn(iconClass, 'bg-transparent active:text-[var(--text-primary)] [-webkit-tap-highlight-color:transparent]')}>
            <Menu className="h-5 w-5" />
          </button>
        ) : (
          <button type="button" data-studio-mobile-primary-control aria-label={backLabel} onClick={onBack} className={buttonClass}><ChevronLeft className="h-5 w-5" /></button>
        )}
        {work&&view==='editor'?<>
          <button type="button" className="ink-current-book" disabled={work.busy}
             aria-label={'管理作品「'+work.title+'」'} onClick={()=>work.open('metadata')}>
            <CurrentBook aria-hidden="true"/><bdi>{work.title}</bdi>
          </button>
          <button type="button" className="ink-round ink-work-menu" disabled={work.busy}
             aria-label="作品操作" onClick={()=>work.open('manage')}><WorkMenu aria-hidden="true"/></button>
        </>:primary ? (
          <nav aria-label="创作视图" className="studio-mobile-tabs flex h-full min-w-0 items-center justify-center gap-5">
            {([{ key: 'assistant', label: '工作台' }, { key: 'editor', label: '写作' }] as const).map(({ key, label }) => (
              <button key={key} type="button" aria-pressed={view === key} onClick={() => onSelectView(key)} className={cn('studio-mobile-view-tab relative h-full min-w-0 px-1 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text-primary)] motion-reduce:transition-none', view === key ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>{label}</button>
            ))}
            {animatedTabs && <span className="studio-mobile-tab-indicator" aria-hidden="true" />}
          </nav>
        ) : <h1 className="min-w-0 truncate text-center text-sm font-semibold text-[var(--text-primary)]">{titles[view]}</h1>}
        {!work&&<><div data-pocket-actions="" className="pocket-actions"/><button type="button" aria-label="退出创作区" title="退出创作区" onClick={onExit} className={buttonClass}><LogOut className="h-5 w-5" /></button></>}
      </div>
    </header>
  )
}
