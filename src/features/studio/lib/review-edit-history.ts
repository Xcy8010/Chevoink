/** In-memory author edit history. Decisions on Agent changes are not history
 * entries; each action needs a currently confirmed document revision and exact
 * review state. A missing/changed receipt cannot be replayed as a new write. */
export type ReviewEditPoint<R> = { content: string; version: string; review: R | null }
export type ReviewEditDirection = 'undo' | 'redo'
type EditEntry<R> = { before: ReviewEditPoint<R>; after: ReviewEditPoint<R> }
type Timeline<R> = { entries: EditEntry<R>[]; cursor: number; current: ReviewEditPoint<R>; pending?: object }
export type ReviewEditRequest<R> = {
  scope: string; direction: ReviewEditDirection; expected: ReviewEditPoint<R>; target: ReviewEditPoint<R>; token: object
}

function sameReview<R>(a: R | null, b: R | null) {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}
export function sameReviewEditPoint<R>(a: ReviewEditPoint<R>, b: ReviewEditPoint<R>) {
  return a.version === b.version && a.content === b.content && sameReview(a.review, b.review)
}

export function planEditVersion(plan: { planHash?: string | null; updatedAt?: string | null; title: string }) {
  return plan.planHash && plan.updatedAt ? JSON.stringify([plan.planHash, plan.updatedAt, plan.title]) : ''
}

export type ReviewEditHistoryActions = {
  canUndo: boolean; canRedo: boolean
  undo: () => Promise<boolean>; redo: () => Promise<boolean>
}

export class ReviewEditHistory<R> {
  private timelines = new Map<string, Timeline<R>>()

  record(scope: string, before: ReviewEditPoint<R>, after: ReviewEditPoint<R>) {
    if (!after.version || before.content === after.content || !scope) return
    const previous = this.timelines.get(scope)
    const entries = previous && !previous.pending && sameReviewEditPoint(previous.current, before)
      ? previous.entries.slice(0, previous.cursor) : []
    entries.push({ before, after })
    // Limit retained whole-text snapshots in long working sessions.
    if (entries.length > 40) entries.shift()
    this.timelines.set(scope, { entries, cursor: entries.length, current: after })
  }

  available(scope: string, content: string, review: R | null, version?: string) {
    const timeline = this.timelines.get(scope)
    const ready = Boolean(timeline && !timeline.pending && timeline.current.content === content &&
      (version === undefined || timeline.current.version === version) && sameReview(timeline.current.review, review))
    return { canUndo: ready && timeline!.cursor > 0, canRedo: ready && timeline!.cursor < timeline!.entries.length }
  }

  begin(scope: string, current: ReviewEditPoint<R>, direction: ReviewEditDirection): ReviewEditRequest<R> | null {
    const timeline = this.timelines.get(scope)
    if (!timeline || timeline.pending || !sameReviewEditPoint(timeline.current, current)) return null
    const entry = timeline.entries[direction === 'undo' ? timeline.cursor - 1 : timeline.cursor]
    if (!entry) return null
    const token = {}
    timeline.pending = token
    return { scope, direction, expected: timeline.current, target: direction === 'undo' ? entry.before : entry.after, token }
  }

  complete(request: ReviewEditRequest<R>, actual: ReviewEditPoint<R>) {
    const timeline = this.timelines.get(request.scope)
    if (timeline?.pending !== request.token) return false
    if (!actual.version || actual.content !== request.target.content) {
      this.timelines.delete(request.scope)
      return false
    }
    timeline.cursor += request.direction === 'undo' ? -1 : 1
    timeline.current = actual
    timeline.pending = undefined
    return true
  }

  // A rejected/stale/unknown write is not retryable history. The author can
  // continue typing after refresh instead of replaying an unverified result.
  invalidate(scope: string) { this.timelines.delete(scope) }
}
