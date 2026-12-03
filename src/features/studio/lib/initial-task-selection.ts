
/** Automatic fallback must not claim focus while an explicit navigation is resolving. */
export function selectTaskFallback<T>(tasks: T[], activeId: string | null, requestedId: string | null, restoring: boolean, sameNovel: boolean): T | null {
  return activeId || requestedId || restoring || !sameNovel ? null : tasks[0] ?? null
}

export function consumeSessionDeepLink(params: URLSearchParams, requestedId: string | null): URLSearchParams {
  if (!requestedId || params.get('session') !== requestedId) return params
  const next = new URLSearchParams(params)
  next.delete('session')
  next.delete('guestDraft')
  return next
}

export function selectInitialTask<T extends { id: string; sessionId: string | null }>(
  tasks: T[], activeId: string | null | undefined, requestedId: string | null,
): T | null {
  if (requestedId) return tasks.find(task => task.id === requestedId || task.sessionId === requestedId) ?? null
  return tasks.find(task => task.id === activeId) ?? tasks[0] ?? null
}
