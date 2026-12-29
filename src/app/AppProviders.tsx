import { ResetCardHost } from '@/features/account/ResetCards'
import { useDeviceAgentExecution } from '@/features/studio/agent/useDeviceAgentExecution'
import { PropsWithChildren, useEffect, useLayoutEffect } from 'react'
import { InkSession } from '@/features/ink-assistant/InkSession'
import { QueryClientProvider } from '@tanstack/react-query'

import { ACCOUNT_REQUIREMENT_EVENT, ApiClientError, requestJson } from '@/app/api-client'
import { useCreditResetRefresh, useLiveConfiguration } from './live-configuration'
import { requestSessionSignIn } from './session-activity'
import { getSessionQueryScope, meQueryKey } from './session-query-cache'
import { isTransientReadError } from './read-recovery'
import { DEVICE_SELECTION_KEY, readDeviceSelection, selectedDevice } from '@/lib/auth-token'
import { isWebClient, isWelcomeRelatedPath } from '@/lib/web-client'
import { DeviceProvider } from '@/components/layout/DeviceProvider'
import { ToastProvider } from '@/components/ui/Toast'
import StartupUpdatePrompt from '@/features/site-content/StartupUpdatePrompt'
import StartupPromptProvider from '@/features/site-content/StartupPromptProvider'
import { hydrateReadingSync } from '@/features/home/reading-sync'
import { captionLogoFinished, captionWaitingForLogo } from '@/lib/desktop-caption'
import { restoreNativeSystemBarsToTheme } from '@/lib/native-app'
import { useTheme } from '@/hooks/useTheme'
import { useShellStore } from '@/store/useShellStore'
import type { UserMePayload } from '../../shared/contracts'

export default function AppProviders({ children }: PropsWithChildren) {
  const theme = useTheme()
  const studioAppearance = useShellStore((state) => state.studioAppearance)
  const authStatus = useShellStore((state) => state.authStatus)
  const viewerId = useShellStore((state) => state.sessionUser?.id ?? null)
  const { client: queryClient, generation } = useShellStore(getSessionQueryScope)
  useLiveConfiguration(queryClient, authStatus, viewerId)
  useCreditResetRefresh(queryClient, authStatus === 'authenticated' ? viewerId : null)
  const deviceSessionId = useShellStore(state => state.deviceSessionId)
  useDeviceAgentExecution(authStatus === 'authenticated' ? viewerId : null, deviceSessionId)
  const setSessionChecking = useShellStore((state) => state.setSessionChecking)
  const setSessionUnavailable = useShellStore((state) => state.setSessionUnavailable)
  const setGuest = useShellStore((state) => state.setGuest)
  const syncSessionUser = useShellStore((state) => state.syncSessionUser)

  useLayoutEffect(() => {
    const splash = document.getElementById('app-loading')
    if (!splash || authStatus === 'checking' || splash.hasAttribute('data-revealing')) return
    const root = document.documentElement
    const platform = root.dataset.bootPlatform
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    const windows = platform === 'windows'
    const windowsReload = windows && navigation?.type === 'reload'
    function revealSplash(splash: HTMLElement) {
      const animate = windows ? windowsReload : platform !== 'android'
      if (studioAppearance.reducedMotion || !animate) {
        splash.remove()
        return
      }
      // This element belongs to the startup document. Later route and task loads never recreate it.
      splash.setAttribute('aria-hidden', 'true')
      splash.setAttribute('data-revealing', '')
      const reveal = splash.getAnimations?.()[0]
      if (reveal) void reveal.finished.then(() => splash.remove(), () => splash.remove())
      else splash.remove()
    }

    const captionPending = 'data-desktop-caption-pending'
    const app = document.getElementById('root')
    const contentReady = () => {
      if (app?.querySelector('span[hidden][data-route-loading]')) return false
      return !Array.from(app?.querySelectorAll('[data-route-loading]:not([hidden]), .boot-splash') ?? [])
        .some(element => element.getClientRects().length > 0)
    }
    const finishDesktopLogo = () => {
      const exiting = 'data-desktop-caption-logo-exiting'
      if (!splash.hasAttribute(captionWaitingForLogo) || splash.hasAttribute(exiting)) return
      splash.setAttribute(exiting, '')
      const logo = splash.querySelector<HTMLElement>('.agent-loading-mark')
      const hidden = () => {
        if (logo) logo.style.visibility = 'hidden'
        // Let Chromium paint the final logo state before moving the native client area.
        requestAnimationFrame(() => requestAnimationFrame(() => splash.setAttribute(captionLogoFinished, '')))
      }
      const reduced = studioAppearance.reducedMotion || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      const fade = reduced ? null : logo?.animate?.([{ opacity: 1 }, { opacity: 0 }], {
        duration: 150, easing: 'ease-out', fill: 'forwards',
      })
      if (fade) void fade.finished.then(hidden, hidden)
      else hidden()
    }
    const advance = () => {
      if (!contentReady()) return false
      if (windows && root.hasAttribute(captionPending)) {
        finishDesktopLogo()
        return false
      }
      revealSplash(splash)
      return true
    }
    if (advance()) return
    // Finish the first reveal with usable content beneath the original splash.
    const observer = new MutationObserver(() => {
      if (advance()) observer.disconnect()
    })
    if (windows) {
      observer.observe(root, { attributes: true, attributeFilter: [captionPending] })
      observer.observe(splash, { attributes: true, attributeFilter: [captionWaitingForLogo] })
    }
    if (app) observer.observe(app, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-route-loading', 'hidden'] })
    return () => observer.disconnect()
  }, [authStatus, studioAppearance.reducedMotion])

  useLayoutEffect(() => {
    document.documentElement.classList.remove('light', 'dark')
    document.documentElement.classList.add(theme)
    // 读取当前页面实际配色，同步 APP 系统栏与浏览器 theme-color。
    restoreNativeSystemBarsToTheme()
  }, [theme])

  useEffect(() => {
    const root = document.documentElement
    root.dataset.studioReducedMotion = studioAppearance.reducedMotion ? 'true' : 'false'
    root.style.setProperty(
      '--studio-body-font',
      studioAppearance.bodyFont === 'serif'
        ? '"Noto Serif SC", "Songti SC", SimSun, serif'
        : '"Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    )
    root.style.setProperty('--studio-editor-font-size', `${studioAppearance.fontSize}px`)
    root.style.setProperty('--studio-editor-line-height', String(studioAppearance.lineHeight))
    root.style.setProperty('--studio-editor-max-width', `${studioAppearance.contentWidth}px`)
  }, [studioAppearance])

  useEffect(() => {
    let disposed = false
    let refreshingRequirements = false
    let recoveryPending = false
    let recovering = false
    let recoveryAttempts = 0
    let recoveryTimer = 0
    const clearRecovery = () => {
      recoveryPending = false
      recoveryAttempts = 0
      window.clearTimeout(recoveryTimer)
    }
    const recoverSession = () => {
      if (disposed || recovering || !recoveryPending || navigator.onLine === false) return
      window.clearTimeout(recoveryTimer)
      recovering = true
      void bootstrapShellSession('recover').finally(() => { recovering = false })
    }
    const scheduleRecovery = () => {
      recoveryPending = true
      if (navigator.onLine === false || recoveryAttempts >= 2) return
      window.clearTimeout(recoveryTimer)
      recoveryTimer = window.setTimeout(recoverSession, [3000, 7000][recoveryAttempts++])
    }
    const canSyncOtherTab = () => isWebClient() && isWelcomeRelatedPath(window.location.pathname)

    async function bootstrapShellSession(mode: 'open' | 'recover' | 'requirements' | 'other-tab' = 'open', canRetrySelection = true) {
      const requestScope = getSessionQueryScope()
      const { client } = requestScope
      const { authTokens } = useShellStore.getState()
      const selection = selectedDevice()
      const opening = mode === 'open' || mode === 'recover'
      const otherTab = mode === 'other-tab'
      const fetchMe = (signal?: AbortSignal) => requestJson<UserMePayload>('/api/users/me', { signal })
      const isCurrentSession = () =>
        !disposed && getSessionQueryScope() === requestScope && useShellStore.getState().authTokens === authTokens
      function selectionChanged(confirmedId?: string) {
        const selected = selectedDevice()
        if (selected === selection || (selected && selected === confirmedId)) return false
        if (opening) {
          client.removeQueries({ queryKey: meQueryKey, exact: true })
          if (canRetrySelection) void bootstrapShellSession('open', false)
          else setSessionUnavailable()
        }
        return true
      }
      if (mode === 'open' && useShellStore.getState().authStatus !== 'authenticated') setSessionChecking()

      try {
        // 经 react-query 缓存拉取：与页面级 ['community','me'] 查询共享同一请求/缓存，避免首屏重复请求 /api/users/me
        // A login in another tab needs a fresh response for its selected
        // device before it can replace this tab's guest session.
        const payload = await (otherTab ? fetchMe() : client.fetchQuery({
          queryKey: meQueryKey,
          queryFn: ({ signal }) => fetchMe(signal),
          // Share in-flight requests with the route, but always verify this login at open.
          staleTime: 0,
          retry: false,
          networkMode: 'always',
        }))

        if (isCurrentSession()) {
          if (otherTab && (!canSyncOtherTab() || selectedDevice() !== selection || payload.deviceSessionId !== selection || !payload.user)) return
          if (selectionChanged(payload.deviceSessionId)) return
          if (opening) clearRecovery()
          if (!payload.user) {
            setGuest()
            return
          }

          if (otherTab) client.setQueryData(meQueryKey, payload)
          syncSessionUser({
            user: payload.user,
            deviceSessionId: payload.deviceSessionId,
            unreadMessageCount: payload.unreadMessageCount ?? 0,
            unreadNotificationCount: payload.unreadNotificationCount ?? 0,
          })

          // 登录后水合书架/阅读进度：拉取云端并合并本地，变更后刷新 /me 让书架列表重算
          if (mode !== 'requirements') {
            const verifiedScope = getSessionQueryScope()
            void hydrateReadingSync().then((changed) => {
              if (changed && !disposed && getSessionQueryScope() === verifiedScope) {
                void verifiedScope.client.invalidateQueries({ queryKey: meQueryKey })
              }
            })
          }
        }
      } catch (error) {
        if (!isCurrentSession() || !opening) {
          return
        }
        if (selectionChanged()) return

        if (error instanceof ApiClientError && (error.status === 401 || error.status === 403)) {
          clearRecovery()
          const previous = readDeviceSelection()?.userId ?? useShellStore.getState().lastVerifiedUserId
          if (error.status === 401 && (previous || error.code === 'AUTH_SESSION_IDLE')) {
            requestSessionSignIn()
            return
          }
          setGuest()
          return
        }

        // A temporary outage must not replace an already verified workspace
        // with a login/loading gate. Recover its session in the background.
        if (useShellStore.getState().authStatus !== 'authenticated') setSessionUnavailable()
        if (isTransientReadError(error)) scheduleRecovery()
        else clearRecovery()
      }
    }

    function refreshAccountRequirements() {
      if (refreshingRequirements || useShellStore.getState().authStatus !== 'authenticated') return
      refreshingRequirements = true
      void bootstrapShellSession('requirements').finally(() => { refreshingRequirements = false })
    }

    function onDeviceSelection(event: StorageEvent) {
      if (event.key !== DEVICE_SELECTION_KEY) return
      const current = useShellStore.getState()
      const selection = selectedDevice()
      if (current.authStatus === 'authenticated' && current.deviceSessionId && current.deviceSessionId !== selection) {
        requestSessionSignIn()
      } else if (selection && canSyncOtherTab() && (current.authStatus === 'guest' || current.authStatus === 'unavailable')) {
        void bootstrapShellSession('other-tab')
      }
    }

    void bootstrapShellSession()
    window.addEventListener(ACCOUNT_REQUIREMENT_EVENT, refreshAccountRequirements)
    window.addEventListener('storage', onDeviceSelection)
    window.addEventListener('online', recoverSession)

    return () => {
      disposed = true
      clearRecovery()
      window.removeEventListener(ACCOUNT_REQUIREMENT_EVENT, refreshAccountRequirements)
      window.removeEventListener('storage', onDeviceSelection)
      window.removeEventListener('online', recoverSession)
    }
  }, [setGuest, setSessionChecking, setSessionUnavailable, syncSessionUser])

  return (
    <DeviceProvider>
      <ToastProvider>
        <StartupPromptProvider>
          <QueryClientProvider key={generation} client={queryClient}>
            <InkSession owner={authStatus === 'authenticated' ? viewerId : null}>
              {children}
            </InkSession>
            <ResetCardHost />
          </QueryClientProvider>
          <StartupUpdatePrompt />
        </StartupPromptProvider>
      </ToastProvider>
    </DeviceProvider>
  )
}
