import { isWebClient, newTabTarget } from '@/lib/web-client'
import { defaultSiteSettings, effectiveSiteSettings } from '@/features/site-content/defaults'
import { usePublicSiteContent } from '@/features/site-content/public-api'
import AnnouncementBell from '@/features/site-content/AnnouncementBell'
import SiteSupportLink from '@/features/site-content/SiteSupportLink'
import { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode, UIEvent, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DesktopCaptionHost } from '@/lib/desktop-caption'
import { SiteLink as Link } from '@/components/EmbeddedRouteLink'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Compass, FileText, LoaderCircle, LogOut, MessageSquareMore, Settings, UserRound, Users, WifiOff } from 'lucide-react'

import { requestJson } from '@/app/api-client'
import { useToast } from '@/components/ui/toast-context'
import { MessageUnreadContext } from './message-unread-context'
import { useFoldWindow, useNativeAndroidTabletLandscape, usePocketViewport } from '@/lib/handheld'
import { FoldStatus } from './FoldStatus'
import { useRailSlide } from './use-rail-slide'
import { useDesktopStudioLayout } from '@/features/studio/components/use-workspace-layout'
import { StudioRailContext } from './studio-rail-context'
import SiteRail from './SiteRail'
import { watchAndroidLayoutMotion } from './android-layout-motion'
import ThemeMenu from './ThemeMenu'
import './site-shell.css'
import './fold-layout.css'
import Button from '@/components/ui/Button'
import QuickCreateSheet from '@/components/layout/QuickCreateSheet'
import { getInteractionBadges, listConversations } from '@/features/community/api'
import GlobalSearchBox from '@/features/search/GlobalSearchBox'
import { enterImmersiveFullscreen } from '@/lib/immersive-fullscreen'
import { isNativeApp } from '@/lib/native-app'
import { useNativeSystemSurface } from '@/lib/useNativeSystemSurface'
import { isMobileClientPlatform, isWindowsDesktopApp } from '@/lib/desktop-app'
import { cn } from '@/lib/utils'
import { useDeviceType } from '@/hooks/useDeviceType'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'
import { useRevealHeader } from '@/hooks/useRevealHeader'
import { preloadProfilePage } from '@/features/profile/load-profile-page'
import { useShellStore } from '@/store/useShellStore'
import { mobileNavItems } from '@/types/app'

type AppShellProps = {
  title: string
  description: string
  children: ReactNode
}

// 底栏重复点击时需要刷新的 React Query key（按路由配置，未配置的路由仅回顶不刷新）
const bottomNavRefreshKeys: Record<string, readonly (readonly string[])[]> = {
  '/': [['home']],
  '/community': [
    ['community', 'posts'],
    ['community', 'topics'],
  ],
}
// 刷新冷却：冷却期内重复点击仅回顶，防止连点打爆接口
const NAV_REFRESH_COOLDOWN_MS = 3_000

export default function AppShell({ title, description, children }: AppShellProps) {
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const publishedContent = usePublicSiteContent()
  const siteSettings = publishedContent.data?.settings
  const effectiveSettings = effectiveSiteSettings(siteSettings)
  const headerNavItems = effectiveSettings.navigation.map(item => ({href:item.url,label:item.label}))
  const quickCreateOpen = useShellStore((state) => state.quickCreateOpen)
  const closeQuickCreate = useShellStore((state) => state.closeQuickCreate)
  const fullscreenEnabled = useShellStore((state) => state.fullscreenEnabled)
  const authStatus = useShellStore((state) => state.authStatus)
  const sessionUser = useShellStore((state) => state.sessionUser)
  const setGuest = useShellStore((state) => state.setGuest)
  const online = useOnlineStatus()
  const isHome = location.pathname === '/'
  const isDiscoverRoute = location.pathname === '/discover'
  const isSearchRoute = location.pathname === '/search'
  // 社区页信息流自身已足够明确，壳层大标题占空间，隐藏页头
  const isCommunityRoute = location.pathname === '/community'
  const isStudioRoute = location.pathname === '/studio' || location.pathname.startsWith('/studio/')
  const isReaderRoute = /^\/novel\/[^/]+\/read\/[^/]+$/.test(location.pathname)
  const captionHost = useContext(DesktopCaptionHost)
  const siteHost = !isStudioRoute && !isReaderRoute ? captionHost : null
  // 作品详情页自带书名主标题，壳层引导文案反而冗余，隐藏页头
  const isNovelDetailRoute = /^\/novel\/[^/]+$/.test(location.pathname)
  // 帖子详情页以正文为中心，壳层大标题会造成信息重复，同样隐藏
  const isPostDetailRoute = /^\/post\/[^/]+$/.test(location.pathname)
  // 消息页自带列表标题，壳层页头只会占掉聊天区高度，隐藏；主容器改为固定不滚动
  const isMessagesRoute = location.pathname === '/messages'
  // 聊天详情态（URL 带 conversationId）：手机端隐藏底部导航，让输入框贴底全屏聊天
  const isMessagesChatRoute = isMessagesRoute && new URLSearchParams(location.search).has('conversationId')
  // 手机端仅首页/发现/搜索保留顶部导航栏，其余页面隐藏并让内容顶上去
  const hideMobileHeader = !(isHome || isDiscoverRoute || isSearchRoute)
  // 关注粉丝/获赞明细页自带紧凑标题，壳层大标题多余，隐藏
  const isMeListRoute = location.pathname === '/me/follows' || location.pathname === '/me/likes'
  // 个人中心页自带头部卡片，壳层大标题多余，隐藏
  const isProfileRoute = location.pathname === '/me'
  // 设置页改用页面内返回按钮（与帖子详情同款），壳层大标题一并隐藏
  const isSettingsRoute = location.pathname === '/settings'
  const isLegalRoute = /^\/legal\/?$/.test(location.pathname)
  const isAuthRoute = location.pathname === '/login' || location.pathname === '/register'
  const isAuthenticated = authStatus === 'authenticated' && !!sessionUser
  const accountRoute = authStatus === 'guest' ? '/login?redirect=%2Fme' : '/me'
  const mainScrollRef = useRef<HTMLDivElement | null>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (shellRef.current) return watchAndroidLayoutMotion(shellRef.current, isStudioRoute)
  }, [isStudioRoute])
  const bottomNavSurfaceRef = useNativeSystemSurface<HTMLElement>('bottom')
  // 各路由离开时的滚动位置：社区与发现页返回时恢复上次浏览位置，其余页面仍回顶
  const scrollPositionsRef = useRef(new Map<string, number>())
  const queryClient = useQueryClient()
  // 底栏重复点击刷新：按路由记录上次刷新时间戳 + 顶部 spinner 展示态
  const navRefreshAtRef = useRef(new Map<string, number>())
  const [bottomNavRefreshing, setBottomNavRefreshing] = useState(false)
  const [headerSearchOpen, setHeaderSearchOpen] = useState(false)
  const [headerFocus, setHeaderFocus] = useState<'search' | 'controls' | null>(null)
  const desktopStudio = useDesktopStudioLayout()
  const studioPocket = usePocketViewport()
  const nativeTabletLandscape = useNativeAndroidTabletLandscape()
  const foldWindow = useFoldWindow()
  const fold = foldWindow !== 'none' && !isReaderRoute
  // Only the desktop banner occupies a row above the shell's safe area.
  const showOfflineBanner = !online && !fold && !isNativeApp() && !isMobileClientPlatform()
  // Detail pages own their bottom bar. The rail stays in a separate column,
  // including when an inner screen shows a conversation and its list together.
  const foldSiteNav = fold && !isStudioRoute
  const slide = useRailSlide(foldSiteNav)
  const siteIndex = isHome || isDiscoverRoute || isSearchRoute || location.pathname === '/rankings' ? 0
    : isMessagesRoute ? 1 : isCommunityRoute ? 3 : isProfileRoute ? 4 : -1
  useLayoutEffect(() => {
    const root = document.documentElement
    // Studio uses the pocket shell throughout the non-desktop range.
    // Keep the original phone styles scoped to their own routes.
    const update = () => root.toggleAttribute('data-studio-pocket', isStudioRoute ? studioPocket : window.innerWidth < 768)
    update()
    if (!isStudioRoute) window.addEventListener('resize', update)
    return () => { window.removeEventListener('resize', update); root.removeAttribute('data-studio-pocket') }
  }, [isStudioRoute, studioPocket])
  const [workspaceRail, setWorkspaceRail] = useState<HTMLElement | null>(null)
  // SiteRail hands off to the workspace on the same paint. Keep the tablet's
  // navigation width independent of the workspace's own file/sidebar toggle.
  const [tabletRailExpanded, setTabletRailExpanded] = useState(false)
  const enteringStudio = desktopStudio && !workspaceRail && (isAuthenticated || authStatus === 'checking')
  const mobileHeader = useDeviceType() === 'mobile'
  // 手机收起顶栏后仍可使用搜索，桌面顶栏则需要为搜索保持可见。
  const keepHeaderVisible = Boolean(siteHost) || headerFocus === 'controls' || (!mobileHeader && (isSettingsRoute || headerSearchOpen || headerFocus === 'search'))
  const { ref: headerRef, hidden: headerHidden } = useRevealHeader(keepHeaderVisible, mainScrollRef, location.pathname)
  const [headerHeight, setHeaderHeight] = useState(56)

  // 全局未读汇总（私信 + 互动 + 新粉丝）：驱动底部导航/侧边栏的消息红点；
  // queryKey 与消息页共用，避免重复请求，30s 轻轮询保持新鲜
  const shellBadgesQuery = useQuery({
    queryKey: ['community', 'interaction-badges'],
    queryFn: getInteractionBadges,
    enabled: isAuthenticated,
    refetchInterval: 30_000,
  })
  const shellConversationsQuery = useQuery({
    queryKey: ['community', 'conversations'],
    queryFn: () => listConversations(),
    enabled: isAuthenticated,
    refetchInterval: 30_000,
  })
  const conversationUnread = (shellConversationsQuery.data?.items ?? []).reduce(
    (sum, item) => sum + item.unreadCount,
    0,
  )
  const totalUnread = !isAuthenticated ? 0 :
    conversationUnread +
    (shellBadgesQuery.data?.interactionsUnseen ?? 0) +
    (shellBadgesQuery.data?.followersUnseen ?? 0)
  // 所有红点数字上限 99，超过也只显示 99
  const unreadBadgeText = totalUnread > 99 ? '99' : `${totalUnread}`

  // 全站沉浸全屏（手机/平板/电脑通用，首次进入弹窗询问、设置页可改）：浏览器禁止页面
  // 加载时自动全屏，故开启后在用户每次点击/触摸时进入并持续保持；关闭开关后立即
  // 退出全屏且不再自动进入；不支持的环境静默降级（进入逻辑见 lib/immersive-fullscreen）
  useEffect(() => {
    // 桌面窗口由 Windows 管理最大化与全屏。网页端才消费沉浸模式偏好。
    if (isNativeApp() || isWindowsDesktopApp()) return
    if (!fullscreenEnabled) {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {})
      }
      return
    }

    window.addEventListener('pointerup', enterImmersiveFullscreen)
    return () => window.removeEventListener('pointerup', enterImmersiveFullscreen)
  }, [fullscreenEnabled])

  useLayoutEffect(() => {
    const headerEl = headerRef.current

    if (!headerEl) {
      return
    }

    const updateHeaderHeight = () => {
      // Rotation scales the shell temporarily. Reserve the unscaled layout box.
      setHeaderHeight(headerEl.offsetHeight)
    }

    updateHeaderHeight()

    const observer = new ResizeObserver(updateHeaderHeight)
    // Native insets can arrive after resize and change padding alone.
    observer.observe(headerEl, { box: 'border-box' })

    return () => observer.disconnect()
  }, [headerRef, siteHost, isStudioRoute, isReaderRoute, hideMobileHeader])

  useEffect(() => {
    const nextScrollRoot = mainScrollRef.current
    // 社区和发现返回时恢复离开前的滚动位置（数据在 React Query 缓存里可同步重建），其余路由回顶
    const savedTop = isCommunityRoute || isDiscoverRoute ? scrollPositionsRef.current.get(location.pathname) ?? 0 : 0

    if (nextScrollRoot) {
      nextScrollRoot.scrollTo({ top: savedTop, behavior: 'auto' })
      if (savedTop > 0) {
        // 列表可能还没撑开高度，下一帧再对齐一次，避免恢复位置被截断
        requestAnimationFrame(() => {
          const scrollRoot = mainScrollRef.current
          if (scrollRoot && Math.abs(scrollRoot.scrollTop - savedTop) > 1) {
            scrollRoot.scrollTo({ top: savedTop, behavior: 'auto' })
          }
        })
      }
    }

  }, [location.pathname, isCommunityRoute, isDiscoverRoute])

  // Animate only the incoming content. Keep the existing router tree, focus and scroll roots.
  useLayoutEffect(() => {
    if (isStudioRoute || isReaderRoute || document.documentElement.dataset.studioReducedMotion === 'true'
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const entry = mainScrollRef.current?.querySelector('.app-main-content')?.animate?.(
      [{ opacity: 0.65 }, { opacity: 1 }], { duration: 160, easing: 'cubic-bezier(.22, .76, .21, 1)' },
    )
    return () => entry?.cancel()
  }, [location.pathname, isReaderRoute, isStudioRoute])

  const handleMainScroll = (event: UIEvent<HTMLDivElement>) => {
    // 持续记录当前路由的滚动位置，供社区和发现页返回时恢复
    scrollPositionsRef.current.set(location.pathname, event.currentTarget.scrollTop)
  }

  // 底栏重复点击当前路由：回顶 + 清滚动记忆；配置了刷新 key 的路由（发现/社区）再触发数据刷新
  const handleBottomNavClick = (event: ReactMouseEvent<HTMLAnchorElement>, target: string) => {
    if (location.pathname !== target) {
      return
    }

    event.preventDefault()
    // 清掉滚动记忆，避免刷新完又跳回旧位置
    scrollPositionsRef.current.delete(target)
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })

    const refreshKeys = bottomNavRefreshKeys[target]
    if (!refreshKeys) {
      return
    }

    const now = Date.now()
    if (now - (navRefreshAtRef.current.get(target) ?? 0) < NAV_REFRESH_COOLDOWN_MS) {
      return
    }

    navRefreshAtRef.current.set(target, now)
    setBottomNavRefreshing(true)
    Promise.all(refreshKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
      .catch((): undefined => undefined)
      .finally(() => setBottomNavRefreshing(false))
  }

  async function handleLogout() {
    try {
      await requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
    } catch {
      toast.error('暂时无法确认退出登录，请稍后重试。')
      return
    }
    setGuest('logout')
    navigate('/login', { replace: true })
  }

  const accountActions = isAuthenticated ? <>
    {isWebClient() && <Link to="/account/profile"><UserRound />我的账户</Link>}
    <Link to="/me"><BookOpen />个人中心</Link>
    <Link to="/settings"><Settings />设置</Link>
    <Link to="/studio"><FileText />我的创作</Link>
    <SiteSupportLink href={effectiveSettings.contact.url} className="text-left" />
    <button type="button" onClick={() => void handleLogout()}><LogOut />退出登录</button>
  </> : null

  const pageName = isHome ? '首页' : isCommunityRoute ? '社区' : isProfileRoute ? '个人中心'
    : isMessagesRoute ? '消息' : isSearchRoute ? '搜索' : location.pathname === '/rankings' ? '榜单' : title
  const customLinks = headerNavItems.filter(item => !defaultSiteSettings.navigation.some(link =>
    link.url === item.href && link.label === item.label))

  const bottomNavClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'app-bottom-link flex min-h-11 min-w-0 items-center justify-center rounded-[var(--radius-pill)] px-3 py-2 text-sm font-medium transition-colors',
      isActive
        ? 'is-selected bg-transparent'
        : 'hover:bg-transparent',
    )

  const siteHeader = (
    <header
      ref={headerRef}
      data-site-header
      className={cn(
        'site-reveal-header fixed left-0 right-0 top-0 z-40 border-b border-[var(--border-subtle)] bg-[var(--surface-default)] px-3 pt-[var(--safe-top)]',
        isStudioRoute && 'hidden lg:hidden',
        isReaderRoute && 'hidden md:hidden',
        hideMobileHeader && !isStudioRoute && !isReaderRoute && 'hidden md:block',
      )}
      data-hidden={headerHidden}
      onFocusCapture={event => {
        if (!event.target.matches(':focus-visible')) {
          setHeaderFocus(null)
          return
        }
        setHeaderFocus(event.target.closest('.site-header-search') ? 'search' : 'controls')
      }}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHeaderFocus(null) }}
    >
      <div className="site-header-row relative flex h-14 items-center gap-2">
        {(isHome || isDiscoverRoute) && <nav className="site-mobile-tabs md:hidden" aria-label="首页与发现">
          <NavLink to="/" end>首页</NavLink><NavLink to="/discover">发现</NavLink>
        </nav>}
        {!isSettingsRoute && !isMeListRoute && (
          <span className="site-page-name hidden truncate text-base font-semibold md:block">{pageName}</span>
        )}
        <GlobalSearchBox onOpenChange={setHeaderSearchOpen} className="site-header-search min-w-0 flex-1" />
        <div className="site-header-actions flex shrink-0 items-center gap-0.5">
          {!isStudioRoute && !isReaderRoute && <AnnouncementBell placement="site" />}
          <ThemeMenu />
        </div>
      </div>
    </header>
  )

  return (
    <MessageUnreadContext.Provider value={totalUnread}>
    <div
      ref={shellRef}
      data-app-shell
      data-fold-layout={fold ? foldWindow : undefined}
      data-studio-route={isStudioRoute || undefined}
      data-native-tablet-landscape={nativeTabletLandscape || undefined}
      data-tablet-rail-expanded={(nativeTabletLandscape && tabletRailExpanded) || undefined}
      data-site-offline={showOfflineBanner || undefined}
      // 壳高随软键盘收缩（iOS 等不缩小布局视口的浏览器），消息输入栏、评论框等随之被顶到键盘上方
      className="flex h-[calc(100dvh-var(--keyboard-inset,0px))] flex-col overflow-hidden bg-[var(--app-bg)] text-[var(--text-primary)]"
      data-site-header-hidden={headerHidden}
      style={{ '--app-header-height': `${headerHeight}px`, '--app-header-visible-height': headerHidden ? '0px' : `${headerHeight}px` } as CSSProperties}
    >
      {fold && <FoldStatus />}
      {showOfflineBanner && (
        <div className="flex shrink-0 items-center justify-center gap-1.5 bg-[var(--surface-muted)] px-3 pb-1.5 pt-[calc(var(--safe-top)+4px)] text-xs text-[var(--text-secondary)]">
          <WifiOff className="h-3.5 w-3.5" />
          当前无网络连接，部分内容可能无法实时更新
        </div>
      )}
      {/* IDE 式布局：侧边栏贴视口左缘常驻文档流，收起/展开只变宽度，右侧内容区随之自然靠拢 */}
      <div className="flex min-h-0 flex-1" data-fold-site-frame={fold && !isStudioRoute || undefined}>
        {!mobileHeader && !fold && !isAuthRoute && !isReaderRoute && (!isStudioRoute || enteringStudio) && (
          <SiteRail account={accountActions}
            tabletExpanded={nativeTabletLandscape ? tabletRailExpanded : undefined}
            onTabletExpand={setTabletRailExpanded}>
            <nav aria-label="站点导航" className="site-more-links">
              <Link to="/me"><BookOpen />个人书架</Link>
              {customLinks.map(item => item.href.startsWith('/') ? (
                <NavLink key={item.href} to={item.href}>{item.label}</NavLink>
              ) : (
                <a key={item.href} href={item.href} target={newTabTarget()} rel="noopener noreferrer">{item.label}</a>
              ))}
            </nav>
          </SiteRail>
        )}

        <div className="min-w-0 flex-1">
          {/* 聊天详情态手机端全出血：去掉壳层水平留白，返回键/输入栏贴近屏幕边缘（气泡与输入框有自身内边距兜底） */}
          <div
            className={cn(
              'mx-auto flex h-full max-w-[var(--shell-max-width)] flex-col px-4 md:px-6 xl:px-8',
              (isMessagesChatRoute || isCommunityRoute) && 'mobile:px-0',
              (isMessagesRoute || isCommunityRoute) && 'md:max-w-none md:px-0 xl:px-0',
              (isStudioRoute || isProfileRoute || isDiscoverRoute) && 'max-w-none px-0 md:px-0 xl:px-0',
            )}
          >
            {siteHost ? createPortal(siteHeader, siteHost) : siteHeader}

        {/* Keep the system bar and the space below the settings navigation outside the scrollport. */}
        <div className={cn(
          'flex min-h-0 flex-1 flex-col',
          (isCommunityRoute || isProfileRoute) && 'mobile:pt-[var(--safe-top)]',
          isSettingsRoute && 'pt-[calc(var(--safe-top)+12px)] md:pt-[calc(var(--app-header-visible-height)+12px)]',
        )}>
          <main
            ref={mainScrollRef}
            data-app-main-scroll
            onScroll={handleMainScroll}
            className={cn(
              'app-main-scroll min-h-0 flex-1 overscroll-contain lg:self-stretch',
              isStudioRoute || isReaderRoute || isMessagesRoute
                ? 'overflow-hidden'
                : // 只声明 overflow-y-auto 时 overflow-x 会隐式变成 auto，子元素负外边距溢出会让整页可横滑，这里明确封死横向
                  'overflow-x-hidden overflow-y-auto',
            )}
          >
            <div
              className={cn(
                'app-main-content space-y-4 pb-[calc(88px+var(--bottom-bar-inset))] pr-0.5 pt-[calc(var(--app-header-height)+12px)] md:space-y-6 md:pb-8',
                // 手机端隐藏顶部导航栏的页面：内容顶上去，只留安全区间距（studio 保持原行为）
                hideMobileHeader && !isStudioRoute && !isSettingsRoute && 'mobile:pt-[calc(var(--safe-top)+12px)]',
                isSettingsRoute && 'space-y-0 pt-0 md:space-y-0',
                isSearchRoute && 'space-y-0 md:space-y-0',
                (isCommunityRoute || isProfileRoute) && 'space-y-0 md:space-y-0 pr-0 mobile:pt-0 md:pt-[var(--app-header-height)]',
                isCommunityRoute && 'md:pb-0',
                isDiscoverRoute && 'space-y-0 md:space-y-0 pr-0 pt-[var(--app-header-height)]',
                isReaderRoute && 'flex h-full min-h-0 flex-col space-y-4 pb-0 md:pb-0 md:pt-0',
                // 创作区手机端由自己的底部导航接管，不再为全局底栏留白
                isStudioRoute && 'flex h-full min-h-0 flex-col space-y-4 md:space-y-4 pb-0 md:pb-0',
                isStudioRoute && '!space-y-0 !pt-0 pr-0',
                // 消息页：列式铺满剩余高度，手机端避让底部导航，桌面端贴合顶栏；app-messages-main 供键盘打开时收紧底部留白
                isMessagesRoute && 'app-messages-main flex h-full min-h-0 flex-col space-y-0 md:space-y-0 pb-[calc(76px+var(--bottom-bar-inset))] md:pb-0 md:pt-[var(--app-header-height)] pr-0',
                // 聊天详情态：输入栏自己承接底部高度，外层不重复留白
                isMessagesChatRoute && 'mobile:pb-0',
                // 作品详情页手机端底栏已隐藏，底部留白交给页面自己的贴底操作栏控制
                isNovelDetailRoute && 'mobile:pb-4',
                // 帖子详情/设置/关注粉丝/获赞明细：底栏隐藏后不再为它预留 88px 底部占位
                (isSettingsRoute || isMeListRoute || isLegalRoute) && 'mobile:pb-[calc(24px+var(--safe-bottom))]',
                isPostDetailRoute && 'mobile:pb-0',
              )}
              style={{ '--app-header-height': `${headerHeight}px` } as CSSProperties}
            >
              {!isHome && !isLegalRoute ? (
                <section
                  className={cn(
                    'app-route-heading space-y-2 px-0.5 pt-1 md:space-y-3 md:pt-2',
                    (isDiscoverRoute || isSearchRoute || location.pathname === '/rankings' || location.pathname.startsWith('/community/topic/')) && 'hidden',
                    isStudioRoute && 'hidden',
                    isReaderRoute && 'hidden',
                    isNovelDetailRoute && 'hidden',
                    isPostDetailRoute && 'hidden',
                    isMessagesRoute && 'hidden',
                    isMeListRoute && 'hidden',
                    isProfileRoute && 'hidden',
                    isSettingsRoute && 'hidden',
                    isCommunityRoute && 'hidden',
                    // 登录/注册页自带页面标题，壳层大标题隐藏
                    isAuthRoute && 'hidden',
                  )}
                >
                  <h1 className="max-w-4xl text-[1.625rem] font-semibold tracking-tight text-[var(--text-primary)] md:text-[2rem]">
                    {title}
                  </h1>
                  <p className="max-w-3xl text-sm leading-6 text-[var(--text-secondary)] md:text-base md:leading-7">
                    {description}
                  </p>
                </section>
              ) : null}
              <StudioRailContext.Provider value={setWorkspaceRail}>{children}</StudioRailContext.Provider>
            </div>
          </main>
        </div>
          </div>
        </div>
      </div>

      <nav
        ref={bottomNavSurfaceRef}
        data-fold-site-nav={foldSiteNav || undefined}
        aria-label={foldSiteNav ? '站点导航' : undefined}
        className={cn(
          'app-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border-subtle)] px-4 pb-[calc(8px+var(--bottom-bar-inset))] pt-3 backdrop-blur md:hidden',
          isReaderRoute && 'hidden',
          // 创作区有自己的底部导航（对话/写作/章节/更多），隐藏全局底栏
          isStudioRoute && 'hidden',
          // 聊天详情态：隐藏底栏让输入框贴底，返回会话列表后恢复
          isMessagesChatRoute && 'hidden',
          // 作品详情页手机端自带贴底操作栏 + 左上返回，隐藏全局底栏让阅读动线更沉浸
          isNovelDetailRoute && 'hidden',
          // 帖子详情以正文为中心：底部评论栏自带贴底入口，隐藏全局底栏
          isPostDetailRoute && 'hidden',
          // 设置页为全屏表单动线，隐藏底栏
          (isSettingsRoute || isLegalRoute) && 'hidden',
          // 关注粉丝/获赞明细（互动消息）为紧凑列表页，隐藏底栏
          isMeListRoute && 'hidden',
        )}
      >
        <div className="mx-auto grid max-w-lg grid-cols-5 items-center gap-2" {...(foldSiteNav ? slide : {})}>
          {foldSiteNav && <span className="fold-lens" data-unselected={siteIndex < 0 || undefined} aria-hidden="true"
            style={{ '--rail-index': siteIndex } as CSSProperties} />}
          {mobileNavItems.slice(0, 2).map((item) => (
            <NavLink
              key={item.href}
              to={item.href === '/me' ? accountRoute : item.href}
              onClick={(event) => handleBottomNavClick(event, item.href === '/me' ? accountRoute : item.href)}
              onPointerEnter={item.href === '/me' ? preloadProfilePage : undefined}
              onFocus={item.href === '/me' ? preloadProfilePage : undefined}
              onPointerDown={item.href === '/me' ? preloadProfilePage : undefined}
              className={({ isActive }) => bottomNavClass({ isActive: isActive || (item.href === '/' && (isDiscoverRoute || isSearchRoute || location.pathname === '/rankings')) })}
            >
              <span className="relative">
                {(
                  <>
                    <span className="sr-only">{item.label}</span>
                    {item.href === '/messages' ? <MessageSquareMore className="h-[22px] w-[22px]" aria-hidden /> : <Compass className="h-[22px] w-[22px]" aria-hidden />}
                  </>
                )}
                {item.href === '/messages' && totalUnread > 0 ? (
                  <span className="absolute -right-3 -top-2 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-center text-[10px] font-semibold leading-none tabular-nums text-white">
                    {unreadBadgeText}
                  </span>
                ) : null}
              </span>
            </NavLink>
          ))}
          <Button onClick={() => navigate('/studio')} variant="ghost" className="app-bottom-create h-11 w-11 justify-self-center px-0" aria-label="进入创作区">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-7 w-7"><rect x="2.5" y="3.5" width="19" height="17" rx="5" /><path d="M12 8v8m-4-4h8" /></svg>
          </Button>
          {mobileNavItems.slice(2).map((item) => (
            <NavLink
              key={item.href}
              to={item.href === '/me' ? accountRoute : item.href}
              onClick={(event) => handleBottomNavClick(event, item.href === '/me' ? accountRoute : item.href)}
              onPointerEnter={item.href === '/me' ? preloadProfilePage : undefined}
              onFocus={item.href === '/me' ? preloadProfilePage : undefined}
              onPointerDown={item.href === '/me' ? preloadProfilePage : undefined}
              className={({ isActive }) => bottomNavClass({ isActive: isActive || (item.href === '/' && (isDiscoverRoute || isSearchRoute || location.pathname === '/rankings')) })}
            >
              {(
                <>
                  <span className="sr-only">{item.label}</span>
                  {item.href === '/community' ? <Users className="h-[22px] w-[22px]" aria-hidden /> : <UserRound className="h-[22px] w-[22px]" aria-hidden />}
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>

      {/* 底栏重复点击刷新时的顶部 spinner，与下拉刷新视觉一致 */}
      {bottomNavRefreshing ? (
        <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--safe-top)+56px)] z-[60] flex justify-center md:hidden">
          <span className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-default)] shadow-[var(--shadow-card)]">
            <LoaderCircle className="h-5 w-5 animate-spin text-[var(--color-brand)]" />
          </span>
        </div>
      ) : null}

      <QuickCreateSheet open={quickCreateOpen} onClose={closeQuickCreate} />

    </div>
    </MessageUnreadContext.Provider>
  )
}
