import { buildParagraphReviewRows } from '../components/diff'
import { advanceAgentAlignedReview, createReviewAlignment, editAlignedReview, validateReviewAlignment, type ReviewAlignment } from '../components/review-alignment'
import type { AgentLocalRollbackSnapshot, ChapterDraftState, ChapterPendingReview, PlanPendingReview } from '../types'
import { buildPendingChapterReview } from './plan-review'

const description = '作者手动修改'

/** A newly created document remains a structural review even if its body is
 * empty; an existing document with identical authored metadata and body does not. */
export function chapterReviewHasChanges(review: ChapterPendingReview) {
  const { before, after } = review
  return !before || before.content !== after.content || before.title !== after.title || before.summary !== after.summary ||
    before.status !== after.status || before.visibility !== after.visibility || before.orderIndex !== after.orderIndex
}

export function planReviewHasChanges(review: PlanPendingReview) {
  return (review.isCreate && !review.partialAccepted) || review.before !== review.after || review.beforeTitle !== review.title
}

export type ReviewEditSpan = { start: number; end: number; replacement: string }

export function reviewAlignment(before: string, after: string, alignment?: ReviewAlignment, author = false): ReviewAlignment {
  return validateReviewAlignment(alignment, before, after) ? alignment : createReviewAlignment(buildParagraphReviewRows(before, after), author)
}

export function authorReviewEdit(before: string, previousAfter: string, nextAfter: string, alignment?: ReviewAlignment, author = false, exact?: ReviewEditSpan) {
  return editAlignedReview(reviewAlignment(before, previousAfter, alignment, author), previousAfter, nextAfter,
    buildParagraphReviewRows(previousAfter, nextAfter), exact)
}

export function advanceAgentReview(before: string, previousAfter: string, nextAfter: string, alignment?: ReviewAlignment, author = false) {
  const advanced = advanceAgentAlignedReview(reviewAlignment(before, previousAfter, alignment, author), previousAfter, nextAfter,
    buildParagraphReviewRows(previousAfter, nextAfter))
  return advanced ?? { before, after: nextAfter, alignment: reviewAlignment(before, nextAfter) }
}

/** Preserve original source offsets, including Windows line endings. */
export function reviewLineEdit(content: string, line: number, expected: string, replacement: string) {
  if (!Number.isInteger(line) || line < 0) return null
  let start = 0
  for (let index = 0; index < line; index++) {
    const newline = content.indexOf('\n', start)
    if (newline < 0) return null
    start = newline + 1
  }
  let end = content.indexOf('\n', start)
  if (end < 0) end = content.length
  else if (end > start && content[end - 1] === '\r') end--
  if (content.slice(start, end) !== expected) return null
  return { content: content.slice(0, start) + replacement + content.slice(end), exact: { start, end, replacement } }
}

/** Preserve unrelated pending Agent units. For a manually touched Agent unit,
 * the comparison point is the current text the author actually edited. */
export function rebaseAuthorReview(before: string, previousAfter: string, nextAfter: string): string {
  return authorReviewEdit(before, previousAfter, nextAfter)?.before ?? before
}

function updatedMetadata(baseline: ChapterDraftState, prior: ChapterDraftState, saved: ChapterDraftState): ChapterDraftState {
  return {
    ...baseline,
    title: prior.title === saved.title ? baseline.title : saved.title,
    summary: prior.summary === saved.summary ? baseline.summary : saved.summary,
    status: prior.status === saved.status ? baseline.status : saved.status,
    visibility: prior.visibility === saved.visibility ? baseline.visibility : saved.visibility,
    orderIndex: prior.orderIndex === saved.orderIndex ? baseline.orderIndex : saved.orderIndex,
  }
}

function rollbackFor(before: ChapterDraftState): AgentLocalRollbackSnapshot {
  return { kind: 'restore_chapter', chapter: {
    id: before.id, title: before.title, summary: before.summary, content: before.content,
    status: before.status, visibility: before.visibility, wordCount: before.content.length, updatedAt: null,
  }, selectedChapterId: before.id }
}

/** Only confirmed saves with a matching authoritative prior revision can create
 * or advance a body review. An independently stale review is left untouched. */
export function recordAuthorChapterSave(existing: ChapterPendingReview | undefined, prior: ChapterDraftState | null, saved: ChapterDraftState): ChapterPendingReview | null {
  if (!prior || prior.id !== saved.id || saved.revision <= prior.revision) return existing ?? null
  if (existing) {
    if (existing.chapterId !== saved.id || existing.after.content !== prior.content || existing.after.revision !== prior.revision) return existing
    const previousBefore = existing.before?.content ?? ''
    const aligned = prior.content === saved.content ? { before: previousBefore, alignment: reviewAlignment(previousBefore, prior.content, existing.alignment, !existing.runId) }
      : authorReviewEdit(previousBefore, prior.content, saved.content, existing.alignment, !existing.runId)
    if (!aligned) return existing
    const before = aligned.before
    const baseline = updatedMetadata(existing.before ?? prior, prior, saved)
    let rollbackSnapshot = existing.rollbackSnapshot
    if (rollbackSnapshot.kind === 'restore_chapter') {
      const previous = rollbackSnapshot.chapter
      rollbackSnapshot = { ...rollbackSnapshot, chapter: {
        ...previous,
        title: prior.title === saved.title ? previous.title : saved.title,
        summary: prior.summary === saved.summary ? previous.summary : saved.summary,
        status: prior.status === saved.status ? previous.status : saved.status,
        visibility: prior.visibility === saved.visibility ? previous.visibility : saved.visibility,
      } }
    }
    const next = { ...existing, before: existing.before || before !== previousBefore ? { ...baseline, content: before } : null,
      after: saved, rollbackSnapshot, alignment: aligned.alignment }
    return chapterReviewHasChanges(next) ? next : null
  }
  if (prior.content === saved.content) return null
  const before = { ...saved, revision: prior.revision, content: prior.content }
  return { ...buildPendingChapterReview({ before, after: saved, rollbackSnapshot: rollbackFor(before), description }),
    alignment: reviewAlignment(before.content, saved.content, undefined, true) }
}

export function recordAuthorPlanSave(existing: PlanPendingReview | null, prior: { title: string; content: string }, saved: { id: string; title: string; content: string }): PlanPendingReview | null {
  if (existing) {
    if (existing.backendArtifactId !== saved.id || existing.after !== prior.content || existing.title !== prior.title) return existing
    const aligned = prior.content === saved.content ? { before: existing.before, alignment: reviewAlignment(existing.before, prior.content, existing.alignment, !existing.runId) }
      : authorReviewEdit(existing.before, prior.content, saved.content, existing.alignment, !existing.runId)
    if (!aligned) return existing
    const before = aligned.before
    const next = { ...existing, title: saved.title,
      beforeTitle: prior.title === saved.title ? existing.beforeTitle : saved.title,
      before, after: saved.content,
      partialAccepted: existing.partialAccepted || before !== existing.before, alignment: aligned.alignment }
    return planReviewHasChanges(next) ? next : null
  }
  if (prior.content === saved.content) return null
  return { id: `plan-author-review-${saved.id}-${Date.now()}`, backendArtifactId: saved.id, title: saved.title,
    beforeTitle: saved.title, before: prior.content, after: saved.content,
    description, createdAt: new Date().toISOString(), alignment: reviewAlignment(prior.content, saved.content, undefined, true) }
}
