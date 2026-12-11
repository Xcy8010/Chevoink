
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

type TaskIdentity = { id: string; sessionId: string | null; localDraftId?: string }

export function matchesTaskWindow(task: TaskIdentity, id: string) {
  return task.id === id || task.sessionId === id || task.localDraftId === id
}

export function selectInitialTask<T extends TaskIdentity>(
  tasks: T[], activeId: string | null | undefined, requestedId: string | null,
): T | null {
  if (requestedId) return tasks.find(task => matchesTaskWindow(task, requestedId)) ?? null
  return (activeId ? tasks.find(task => matchesTaskWindow(task, activeId)) : null) ?? tasks[0] ?? null
}
