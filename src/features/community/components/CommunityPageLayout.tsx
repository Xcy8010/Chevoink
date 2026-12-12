import { agentMarkUrl } from '@/lib/brand-assets'
import { UserRound } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { Skeleton } from '@/components/ui/Skeleton'
import Avatar from '@/features/community/components/Avatar'
import { useShellStore } from '@/store/useShellStore'
import GlobalSearchBox from '@/features/search/GlobalSearchBox'
import { useRevealHeader } from '@/hooks/useRevealHeader'
import { preloadProfilePage } from '@/features/profile/load-profile-page'
import '../community-feed.css'

const feedStackClass = 'community-feed-rows divide-y divide-[var(--border-subtle)]'

type CommunityPageLayoutProps = {
  toolbar: ReactNode
  topicRail: ReactNode
  composer?: ReactNode
  children: ReactNode
}

export function CommunityPageLayout({ toolbar, topicRail, composer, children }: CommunityPageLayoutProps) {
  const user = useShellStore(state => state.sessionUser)
  const [searchOpen, setSearchOpen] = useState(false)
  const [focusWithin, setFocusWithin] = useState(false)
  const { ref, hidden } = useRevealHeader(searchOpen || focusWithin)
  useEffect(() => {
    if (!searchOpen) return
    const root = ref.current?.closest<HTMLElement>('[data-app-main-scroll]')
    if (!root) return
    const previousOverflow = root.style.overflowY
    root.style.overflowY = 'hidden'
    return () => { root.style.overflowY = previousOverflow }
  }, [ref, searchOpen])
  return (
    <section
      data-community-layout
      data-search-open={searchOpen}
      aria-label="社区讨论"
      className="community-page mobile-empty-column"
    >
      <div className="community-layout-grid">
      <header ref={ref} data-community-header data-hidden={hidden} onFocusCapture={event => setFocusWithin(event.target.matches(':focus-visible'))} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusWithin(false) }} className="community-reveal-header community-feed-header border-b border-[var(--border-subtle)]">
        <div className="relative grid h-14 grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 md:hidden">
          <Link
            data-community-search-chrome
            to={user ? '/me' : '/login?redirect=%2Fcommunity'}
            aria-label={user ? '我的主页' : '去登录'}
            onPointerEnter={user ? preloadProfilePage : undefined}
            onFocus={user ? preloadProfilePage : undefined}
            onPointerDown={user ? preloadProfilePage : undefined}
            className="press-feedback grid h-10 w-10 place-items-center justify-self-start rounded-full text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
          >
            {user ? <Avatar name={user.nickname} src={user.avatarUrl} size="sm" /> : <UserRound className="h-5 w-5" />}
          </Link>
          <Link data-community-search-chrome to="/" aria-label="启创墨域首页" className="press-feedback grid h-12 w-12 place-items-center rounded-full">
            <img src={agentMarkUrl} alt="" width="46" height="46" className="h-[46px] w-[46px] object-contain" />
          </Link>
          <GlobalSearchBox compact onOpenChange={setSearchOpen} className="justify-self-end" />
        </div>
        <div className="community-header-controls" data-community-search-chrome aria-hidden={searchOpen} ref={node => { if (node) node.inert = searchOpen }}>
          <div className="community-sortbar flex h-12 items-stretch">{toolbar}</div>
          <div className="community-topic-panel">
            {topicRail}
          </div>
        </div>
      </header>
      {composer}
      <div className="community-feed-column mobile-empty-column" data-community-feed-content aria-hidden={searchOpen} ref={node => { if (node) node.inert = searchOpen }}>
        {children}
      </div>
      </div>
    </section>
  )
}

export function CommunityFeedRows({ children }: { children: ReactNode }) {
  return <div className={feedStackClass}>{children}</div>
}

export function CommunityFeedSkeleton() {
  return (
    <div
      data-community-feed-skeleton
      className="mobile:[&_.skeleton-shimmer:not(.community-feed-skeleton-line)]:animate-none"
      aria-busy="true"
      aria-label="讨论加载中"
    >
      <CommunityFeedRows>
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="community-post-row grid grid-cols-[40px_minmax(0,1fr)] gap-x-3 px-3 py-3 md:grid-cols-[44px_minmax(0,1fr)] md:px-5">
            <Skeleton className="community-row-avatar row-span-2 size-11 self-start rounded-full" />
            <div className="community-row-byline flex h-6 min-w-0 items-center gap-3">
              <Skeleton className="h-3 w-16 rounded-full" />
              <Skeleton className="h-2 w-10 rounded-full" />
              <Skeleton className="h-2 w-12 rounded-full" />
            </div>
            <div className="col-start-2 mt-1.5 min-w-0 md:mt-0.5" aria-hidden>
              <div className="flex h-[1.65em] items-center text-base md:text-[15px]">
                <Skeleton className={row % 2 ? 'community-feed-skeleton-line h-2.5 w-4/5 rounded-full' : 'community-feed-skeleton-line h-2.5 w-2/3 rounded-full'} />
              </div>
              {row === 3 && (
                <div className="flex h-[1.65em] items-center text-base md:hidden">
                  <Skeleton className="community-feed-skeleton-line h-2.5 w-1/3 rounded-full" />
                </div>
              )}
            </div>
            <div className="community-row-footer col-start-2 mt-2 flex h-11 items-center justify-between md:h-9 md:justify-start md:gap-7">
              {[0, 1, 2].map(action => <Skeleton key={action} className="h-2 w-7 rounded-full" />)}
              <Skeleton className="h-2 w-4 rounded-full md:ml-auto" />
            </div>
          </div>
        ))}
      </CommunityFeedRows>
    </div>
  )
}

export function CommunityPageSkeleton() {
  return (
    <CommunityPageLayout
      toolbar={(
        <div className="grid w-full grid-cols-2 items-center justify-items-center text-[16px] font-semibold text-[var(--text-tertiary)] md:text-[15px]" aria-hidden>
          <span>推荐</span>
          <span>最新</span>
        </div>
      )}
      topicRail={(
        <div className="flex size-11 items-center justify-center md:w-20" aria-hidden>
          <Skeleton className="size-[18px] rounded-md md:h-3 md:w-[72px] md:rounded-full" />
        </div>
      )}
      composer={(
        <div className="community-composer-trigger community-composer-loading" aria-hidden>
          <Skeleton className="size-full rounded-full md:size-[17px] md:rounded-md" />
          <Skeleton className="hidden h-3 w-7 rounded-full md:block" />
        </div>
      )}
    >
      <span hidden data-route-loading />
      <CommunityFeedSkeleton />
    </CommunityPageLayout>
  )
}
