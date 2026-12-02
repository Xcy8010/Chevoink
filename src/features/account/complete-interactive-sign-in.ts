import { claimGuestDraft } from '@/features/studio/guest-composer-draft'
import type { QueryClient } from '@tanstack/react-query'

import { getSessionQueryScope, meQueryKey } from '@/app/session-query-cache'
import { hydrateReadingSync } from '@/features/home/reading-sync'
import { useShellStore } from '@/store/useShellStore'
import type { AuthSessionPayload, UserMePayload } from '../../../shared/contracts'

// Hold the submitted dialog through the short Studio bootstrap. Slow connections
// still reveal Studio's normal loading and error states after the handoff.
function showStudioAfterSignIn(commit: () => void) {
  const transition = document.startViewTransition(async () => {
    commit()
    if (document.querySelector('.studio-workspace[data-platform]')) return
    await new Promise<void>(resolve => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('.studio-workspace[data-platform]')) finish()
      })
      const timer = window.setTimeout(finish, 350)
      function finish() {
        observer.disconnect()
        window.clearTimeout(timer)
        resolve()
      }
      observer.observe(document.body, { childList: true, subtree: true })
    })
  })
  // A hidden tab or a navigation can skip the visual transition. The browser
  // still runs the callback and completes the session change.
  void transition.ready.catch(() => undefined)
  return transition.updateCallbackDone
}

export function completeInteractiveSignIn(client: QueryClient, session: AuthSessionPayload, redirectPath = '') {
  const commit = () => applySession(client, session, redirectPath)
  if (/^\/studio(?:[/?#]|$)/.test(redirectPath) && typeof document.startViewTransition === 'function' && document.querySelector('.gs')) {
    return showStudioAfterSignIn(commit)
  } else {
    commit()
  }
}

function applySession(client: QueryClient, session: AuthSessionPayload, redirectPath = '') {
  claimGuestDraft(redirectPath, session.user.id)
  const previousScope = getSessionQueryScope()
  const cached = client.getQueryState<UserMePayload>(meQueryKey)
  // Discard the guest request and any response belonging to a previous account
  // before a protected route can mount under the newly authenticated session.
  if (cached?.status !== 'success' || cached.data?.user?.id !== session.user.id) {
    client.removeQueries({ queryKey: meQueryKey, exact: true })
  }

  useShellStore.getState().setAuthenticated(session)
  const signedInScope = getSessionQueryScope()
  const sessionClient = client === previousScope.client ? signedInScope.client : client
  if (sessionClient === client) void client.invalidateQueries()
  void hydrateReadingSync().then(changed => {
    if (changed && getSessionQueryScope() === signedInScope) {
      void sessionClient.invalidateQueries({ queryKey: meQueryKey })
    }
  })
}
