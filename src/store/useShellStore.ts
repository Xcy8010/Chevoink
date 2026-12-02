import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { selectDevice, selectedDevice, setSessionToken } from '@/lib/auth-token'
import {
  DEFAULT_STUDIO_APPEARANCE,
  normalizeStudioAppearance,
  type StudioAppearancePreferences,
} from '@/features/studio/studio-preferences'
import { normalizeTheme, type ThemeMode } from '@/types/app'
import type { AuthTokenPair, User } from '../../shared/contracts'

type AuthStatus = 'checking' | 'guest' | 'authenticated' | 'unavailable'

type ShellState = {
  theme: ThemeMode
  studioAppearance: StudioAppearancePreferences
  /** 全站沉浸全屏开关由设置页控制，默认关闭。 */
  fullscreenEnabled: boolean
  explicitlySignedOut: boolean
  quickCreateOpen: boolean
  authStatus: AuthStatus
  lastVerifiedUserId: string | null
  deviceSessionId: string | null
  sessionUser: User | null
  authTokens: AuthTokenPair | null
  unreadMessageCount: number
  unreadNotificationCount: number
  setTheme: (theme: ThemeMode) => void
  setStudioAppearance: (appearance: Partial<StudioAppearancePreferences>) => void
  setFullscreenEnabled: (enabled: boolean) => void
  openQuickCreate: () => void
  closeQuickCreate: () => void
  setSessionChecking: () => void
  setSessionUnavailable: () => void
  setAuthenticated: (payload: {
    user: User
    tokens?: AuthTokenPair | null
    unreadMessageCount?: number
    unreadNotificationCount?: number
  }) => void
  syncSessionUser: (payload: {
    user: User
    deviceSessionId?: string
    unreadMessageCount: number
    unreadNotificationCount: number
  }) => void
  setGuest: (reason?: 'logout') => void
}

export const useShellStore = create<ShellState>()(
  persist(
    (set, get) => ({
      theme: 'system',
      studioAppearance: DEFAULT_STUDIO_APPEARANCE,
      fullscreenEnabled: false,
      explicitlySignedOut: false,
      quickCreateOpen: false,
      authStatus: 'checking',
      lastVerifiedUserId: null,
      deviceSessionId: null,
      sessionUser: null as User | null,
      authTokens: null as AuthTokenPair | null,
      unreadMessageCount: 0,
      unreadNotificationCount: 0,
      setTheme: (theme) => set({ theme }),
      setStudioAppearance: (appearance) => set((state) => ({
        studioAppearance: normalizeStudioAppearance({ ...state.studioAppearance, ...appearance }),
      })),

      setFullscreenEnabled: (enabled) => set({ fullscreenEnabled: enabled }),
      openQuickCreate: () => set({ quickCreateOpen: true }),
      closeQuickCreate: () => set({ quickCreateOpen: false }),
      setSessionChecking: () =>
        set({
          authStatus: 'checking',
        }),
      setSessionUnavailable: () =>
        set({
          authStatus: 'unavailable',
          sessionUser: null,
          authTokens: null,
          unreadMessageCount: 0,
          unreadNotificationCount: 0,
        }),
      setAuthenticated: ({ user, tokens = null, unreadMessageCount, unreadNotificationCount }) => {
        // 登录令牌落盘：安卓壳 cookie 未及时刷盘时以 Authorization 头做备选通道，避免杀后台丢登录态；
        // 优先存长效 refresh 令牌（30 天），服务端闸口会静默重签 access，Bearer 备选通道寿命不缩短
        setSessionToken(tokens?.refreshToken ?? tokens?.accessToken ?? null)
        const deviceSessionId = tokens?.deviceSessionId ?? null
        selectDevice(deviceSessionId, user.id)
        set({
          explicitlySignedOut: false,
          authStatus: 'authenticated',
          lastVerifiedUserId: user.id,
          deviceSessionId,
          sessionUser: user,
          authTokens: tokens,
          unreadMessageCount: unreadMessageCount ?? user.unreadMessageCount ?? 0,
          unreadNotificationCount: unreadNotificationCount ?? user.unreadNotificationCount ?? 0,
        })
      },
      syncSessionUser: ({ user, deviceSessionId, unreadMessageCount, unreadNotificationCount }) => {
        if (deviceSessionId) selectDevice(deviceSessionId, user.id)
        set((state) => ({
          explicitlySignedOut: false,
          authStatus: 'authenticated',
          lastVerifiedUserId: user.id,
          deviceSessionId: deviceSessionId ?? state.deviceSessionId,
          sessionUser: user,
          authTokens: state.authTokens,
          unreadMessageCount: unreadMessageCount ?? user.unreadMessageCount ?? 0,
          unreadNotificationCount: unreadNotificationCount ?? user.unreadNotificationCount ?? 0,
        }))
      },
      setGuest: (reason) => {
        // 会话已确认无效或主动退出：同步清掉本地备选令牌
        const device = get().deviceSessionId
        if (!device || !selectedDevice() || device === selectedDevice()) {
          selectDevice(null)
          setSessionToken(null)
        }
        set({
          explicitlySignedOut: reason === 'logout' || get().explicitlySignedOut,
          authStatus: 'guest',
          lastVerifiedUserId: null,
          deviceSessionId: null,
          sessionUser: null,
          authTokens: null,
          unreadMessageCount: 0,
          unreadNotificationCount: 0,
        })
      },
    }),
    {
      name: 'chevoink-shell',
      partialize: (state) => ({
        lastVerifiedUserId: state.lastVerifiedUserId,
        themePreference: state.theme,
        studioAppearance: state.studioAppearance,
        fullscreenEnabled: state.fullscreenEnabled,
        explicitlySignedOut: state.explicitlySignedOut,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as (Partial<ShellState> & { themePreference?: ThemeMode }) | undefined
        // Older releases persisted light on any shell update, even before a user chose a theme.
        const oldTheme = persisted?.theme === 'dark' ? 'dark' : 'system'
        return {
          ...currentState,
          lastVerifiedUserId: typeof persisted?.lastVerifiedUserId === 'string' ? persisted.lastVerifiedUserId : null,
          theme: normalizeTheme(persisted?.themePreference ?? oldTheme),
          studioAppearance: normalizeStudioAppearance(persisted?.studioAppearance),
          fullscreenEnabled: persisted?.fullscreenEnabled ?? currentState.fullscreenEnabled,
          explicitlySignedOut: persisted?.explicitlySignedOut === true,
        }
      },
    },
  ),
)
