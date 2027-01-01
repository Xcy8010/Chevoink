import { inkDocument, type InkDocument } from '@/features/ink-assistant/ink-destinations'

// On an already mounted work the session query is not consumed by initial
// hydration. Select that exact session first and carry the document into its
// visit. With no server session the existing local editor can still open it.
export function inkWorkspaceLink(path: string, novelId: string, current: string | null,
  tasks: ReadonlyArray<{ sessionId: string | null }>) {
  const work = /^\/studio\/novel\/([\w-]{1,64})(?:\?|$)/u.exec(path)?.[1]
  if (!work) return
  const params = new URLSearchParams(path.split('?')[1])
  const requested = params.get('session')
  if (requested === 'new') return
  if (work !== novelId) return { kind: 'route' as const, work, path }
  const document = inkDocument(params)
  if (!document) return
  const sessionId = requested ?? current ?? tasks.find(task => task.sessionId)?.sessionId
  return { kind: 'select' as const, work, document, sessionId }
}

// A plan link names the backend artifact. Only the receiving work's accessible
// folder can supply its tree ID. A cached local plan of the same name cannot.
export function resolveInkDocument(document: InkDocument, chapters: ReadonlyArray<{ id: string }>,
  plans: ReadonlyArray<{ id: string; backendArtifactId?: string | null }>) {
  if (document.kind === 'memory') return document
  if (document.kind === 'chapter') return chapters.some(chapter => chapter.id === document.id) ? document : undefined
  const plan = plans.find(item => item.backendArtifactId === document.id)
  return plan && { kind: document.kind, id: plan.id }
}
