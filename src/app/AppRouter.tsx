import { registerSiteTab } from '@/lib/site-tab'
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate, useNavigationType, type Location } from 'react-router-dom'

import { AppNavigationTypeContext, AccountTrailContext, usePhoneAccountTrail } from '@/app/navigation-type'
import { appRoutes } from '@/app/route-config'
import AccountAccessGate from '@/app/routes/AccountAccessGate'
import AuthPage from '@/app/routes/AuthPage'
import { AccountDialogVisibility } from '@/features/account/account-dialog-visibility'
import '@/features/account/welcome-transition.css'
import AppShell from '@/components/layout/AppShell'
import { FoldStatus } from '@/components/layout/FoldStatus'
import { useFoldWindow } from '@/lib/handheld'
import DesktopWindowFrame from '@/components/layout/DesktopWindowFrame'
import { isMobileClientPlatform, isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { isWebClient, isWelcomeRelatedPath, isWelcomePublicPath } from '@/lib/web-client'
import { DesktopCaptionHost } from '@/lib/desktop-caption'
import { Skeleton, SkeletonText } from '@/components/ui/Skeleton'
import { authRedirectPath, isAuthPolicyLocation } from '@/features/account/auth-api'
import { requiresLegacyEmailBinding } from '@/features/account/account-access'
import { studioPhoneRequired as requiresStudioPhone } from '@/features/account/studio-phone-access'
import { useShellStore } from '@/store/useShellStore'
import { listenForSessionActivity, REAUTHENTICATION_REQUIRED } from './session-activity'
import { readDeviceSelection } from '@/lib/auth-token'

// Account, author and commerce pages have their own scrolling and back
// controls. Keep them mounted when the display changes, without site tabs.
function StandaloneRoute({ children }: PropsWithChildren) {
  const layout = useFoldWindow()
  return <div className="standalone-frame" data-fold-layout={layout === 'none' ? undefined : layout}>
    <div className="app-standalone-route">{children}</div>
    {layout !== 'none' && <FoldStatus />}
  </div>
}

/** 未指定专属骨架的懒加载路由通用占位 */
const defaultRouteFallback = (
  <div className="space-y-4 py-2" aria-busy="true" aria-label="页面加载中">
    <Skeleton className="h-7 w-48" />
    <SkeletonText lines={4} />
    <Skeleton className="h-40 w-full rounded-[var(--radius-xl)]" />
  </div>
)

export function AppRoutes() {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => registerSiteTab(location.pathname, navigate), [location.pathname, navigate])
  const navigationType = useNavigationType()
  const previousPage = useRef<Location | null>(null)
  const previousAuth = useRef<Location | null>(null)
  const client = useQueryClient()
  const viewer = useShellStore(state => state.authStatus === 'authenticated' ? state.sessionUser?.id : null)
  const tokens = useShellStore(state => state.authTokens)
  const deviceId = useShellStore(state => state.deviceSessionId)
  useEffect(() => {
    if (!viewer || !deviceId) return
    return listenForSessionActivity(viewer, deviceId, () => {
      const current = useShellStore.getState()
      return current.sessionUser?.id === viewer && current.deviceSessionId === deviceId && current.authTokens === tokens
    })
  }, [viewer, deviceId, tokens])
  useLayoutEffect(() => {
    function onExpiry() {
      const shell = useShellStore.getState()
      if (shell.authStatus === 'guest') return
      const owner = shell.sessionUser?.id ?? readDeviceSelection()?.userId ?? shell.lastVerifiedUserId
      window.dispatchEvent(new Event('chevoink:session-expired'))
      previousPage.current = null
      shell.setGuest()
      client.clear()
      if (!/^\/(?:login|register|report|appeal)\/?$/i.test(location.pathname)) {
        const redirect = location.pathname + location.search + location.hash
        navigate('/login?' + new URLSearchParams({ redirect }), { replace: true, state: { resumeOwner: owner ?? '' } })
      }
    }
    window.addEventListener(REAUTHENTICATION_REQUIRED, onExpiry)
    return () => window.removeEventListener(REAUTHENTICATION_REQUIRED, onExpiry)
  }, [client, location, navigate])
  const path = location.pathname.toLowerCase().replace(/\/+$/, '')
  const authMode = path === '/login' ? 'login' : path === '/register' ? 'register' : undefined
  const webClient = isWebClient()
  const checkingSession = useShellStore(state => state.authStatus === 'checking')
  const signedOut = useShellStore(state => state.explicitlySignedOut)
  const guest = useShellStore(state => state.authStatus === 'guest')
  // Only an initial, unqualified guest visit starts mobile Studio. In-app
  // navigation to the community, auth returns, deep links and back remain intact.
  const [phoneLaunch] = useState(() => {
    if (path || location.search || location.hash || navigationType !== 'POP' || !isMobileClientPlatform()) return null
    const visit = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined
    return visit?.type === 'back_forward' ? null : location.key
  })
  const [entryKey] = useState(() => {
    const load = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined
    const enteringSite = !path && !location.search && !location.hash && navigationType === 'POP'
    return (webClient || isWindowsDesktopApp() || isNativeApp()) && enteringSite && load?.type !== 'reload' && load?.type !== 'back_forward' ? location.key : null
  })
  const webEntry = entryKey !== null && entryKey === location.key
  const needsVerifiedPhone = useShellStore(state => state.authStatus === 'authenticated'
    && requiresStudioPhone(state.sessionUser))
  const needsEmailBinding = useShellStore(state => state.authStatus === 'authenticated' && requiresLegacyEmailBinding(state.sessionUser))
  const studio = path === '/studio' || path.startsWith('/studio/')
  const studioPhoneRequired = studio && needsVerifiedPhone
  const studioBlocked = studio && needsEmailBinding
  const authPolicy = isAuthPolicyLocation(location)
  const authLocation = authMode ? location : authPolicy ? previousAuth.current : null
  const hasOverlay = Boolean(authMode || studioBlocked)
  const accountTrail = usePhoneAccountTrail(location, navigationType, viewer ?? null,
    checkingSession || hasOverlay || authPolicy)
  useLayoutEffect(() => {
    if (authMode) previousAuth.current = location
    else if (!authPolicy) previousAuth.current = null
    // Keep the original page behind the registration dialog when returning from a policy.
    if (!hasOverlay && !authPolicy && path !== '/create' && !/^\/admin(?:\/|$)/.test(path)) previousPage.current = location
  }, [authMode, authPolicy, hasOverlay, location, path])
  const previous = previousPage.current
  const canShowPrevious = previous && !(studioBlocked && /^\/studio(?:\/|$)/i.test(previous.pathname))
  // The session cache rotates after sign-in, taking previousPage with it. Keep
  // the originating Welcome or Studio page behind the dialog until redirect.
  const redirectParams = authMode ? new URLSearchParams(location.search) : null
  const returnPath = redirectParams && redirectParams.get('recovery') !== '1' ? authRedirectPath(redirectParams.get('redirect')) : ''
  const returningToWelcome = webClient && /^\/welcome\/?(?:[?#]|$)/i.test(returnPath)
  const returningToStudio = viewer && /^\/studio(?:[/?#]|$)/i.test(returnPath) && !needsEmailBinding
    && (location.state?.resumeOwner === undefined || location.state.resumeOwner === viewer)
  const fallbackPage = returningToWelcome || returningToStudio ? returnPath : '/'
  const background = hasOverlay ? (canShowPrevious ? previous : fallbackPage) : location
  const closeOverlay = () => navigate(background, { replace: true })

  if (phoneLaunch !== null && phoneLaunch === location.key && !path) {
    if (checkingSession) return null
    if (guest) return <><span hidden data-route-loading /><Navigate to="/studio" state={{ studioStart: true }} replace /></>
  }
  if (webEntry) {
    if (checkingSession) return null
    if (viewer) return <>
      {/* The native/mobile startup splash must survive the empty redirect
          commit and hand over only once Studio's existing loading marker settles. */}
      {(isNativeApp() || isMobileClientPlatform()) && <span hidden data-route-loading />}
      <Navigate to="/studio" replace />
    </>
    if (guest && webClient && !signedOut) return <Navigate to="/welcome" replace />
  }

  return (
    <AccountAccessGate studioPhoneRequired={studioPhoneRequired}>
      {/* Routes supplies a fixed location to preserve the page under an auth overlay, which masks the router action. */}
      <AppNavigationTypeContext.Provider value={hasOverlay ? null : navigationType}>
        <AccountTrailContext.Provider value={accountTrail}>
        <Routes location={background}>
          {appRoutes.map((route) => {
            // Reuse the revealed boundary while a web page loads its first chunk.
            const webPage = webClient && isWelcomeRelatedPath(route.path)
            const publicWelcome = webClient && isWelcomePublicPath(route.path)
            const content = (
              <Suspense key={webPage || publicWelcome ? 'account-web' : route.path}
                fallback={<><span hidden data-route-loading />{publicWelcome ? <span role="status" className="sr-only">正在打开页面</span> : route.fallback ?? defaultRouteFallback}</>}>
                {publicWelcome ? <div key={route.path} className="welcome-route-entry">{route.element}</div> : route.element}
              </Suspense>
            )
            return <Route
              key={route.path}
              path={route.path}
              element={
                route.useShell === false ? (
                  <StandaloneRoute>{content}</StandaloneRoute>
                ) : (
                  // Suspense 放在壳内：顶栏/底栏立即可交互，只内容区显示骨架
                  <AppShell title={route.title} description={route.description}>
                    {content}
                  </AppShell>
                )
              }
            />
          })}
        </Routes>
        </AccountTrailContext.Provider>
      </AppNavigationTypeContext.Provider>
      {authLocation && !checkingSession && <AccountDialogVisibility.Provider value={!authPolicy}>
        {/* The form stays mounted on its original history entry while its legal document is open. */}
        <Routes location={authLocation}>
          <Route path="/login/*" element={<AuthPage mode="login" onClose={closeOverlay} hasPageBehind={Boolean(canShowPrevious)} />} />
          <Route path="/register/*" element={<AuthPage mode="register" onClose={closeOverlay} hasPageBehind={Boolean(canShowPrevious)} />} />
        </Routes>
      </AccountDialogVisibility.Provider>}
    </AccountAccessGate>
  )
}

export default function AppRouter({ children }: PropsWithChildren) {
  const [captionHost, setCaptionHost] = useState<HTMLElement | null>(null)
  return <BrowserRouter>
    {isWindowsDesktopApp() && <DesktopWindowFrame onContentHost={setCaptionHost} />}
    {/* The native caption survives changes to the session's query provider. */}
    <DesktopCaptionHost.Provider value={captionHost}>{children}</DesktopCaptionHost.Provider>
  </BrowserRouter>
}
